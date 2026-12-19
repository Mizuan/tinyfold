import { Head } from '@inertiajs/react';
import { Copy, Files, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import FileNameField from '@/components/tools/file-name-field';
import ToolActions from '@/components/tools/tool-actions';
import type { ToolProgress, ToolResult } from '@/components/tools/tool-actions';
import ToolShell from '@/components/tools/tool-shell';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { FileProblem } from '@/hooks/use-file-list';
import { safeFileName } from '@/lib/files';
import { checkPdf, isPdf } from '@/lib/pdf';
import { startEditor } from '@/tools/edit-pdf/client';
import type { EditorClient } from '@/tools/edit-pdf/client';
import { ColorPicker, IconButton, INKS } from '@/tools/edit-pdf/controls';
import { loadFace } from '@/tools/edit-pdf/font-faces';
import {
    change,
    countChanges,
    emptyHistory,
    redo,
    undo,
} from '@/tools/edit-pdf/history';
import type { History } from '@/tools/edit-pdf/history';
import { nudge } from '@/tools/edit-pdf/item-box';
import { stopReading } from '@/tools/edit-pdf/ocr';
import PageView from '@/tools/edit-pdf/page-view';
import type { Mode, Selection } from '@/tools/edit-pdf/page-view';
import { preparePicture } from '@/tools/edit-pdf/pictures';
import type { Picture } from '@/tools/edit-pdf/pictures';
import { moveBox, placePicture } from '@/tools/edit-pdf/place';
import SignatureDialog from '@/tools/edit-pdf/signature-dialog';
import { LinePanel, TextItemPanel } from '@/tools/edit-pdf/text-panel';
import Toolbar from '@/tools/edit-pdf/toolbar';
import type {
    DocumentInfo,
    Edits,
    Item,
    LineEdit,
    LineOutcomes,
    PageLine,
    TextItem,
} from '@/tools/edit-pdf/types';

const MAX_MB = 100;
const MAX_PAGES = 1000;

const plural = (count: number, one: string, many: string) =>
    `${count} ${count === 1 ? one : many}`;

type OpenPdf = { name: string; client: EditorClient; info: DocumentInfo };

type TextStyle = Pick<TextItem, 'font' | 'bold' | 'italic' | 'color'>;

let lastId = 0;
const newId = (kind: string) => `${kind}-${++lastId}`;

export default function EditPdf() {
    const [pdf, setPdf] = useState<OpenPdf | null>(null);
    const [opening, setOpening] = useState(false);
    const [history, setHistory] = useState<History>(emptyHistory);
    const [selection, setSelection] = useState<Selection>(null);
    const [mode, setMode] = useState<Mode>('select');
    const [zoom, setZoom] = useState(1);
    const [room, setRoom] = useState(0);
    const [pictures, setPictures] = useState<Record<string, Picture>>({});
    const [signatures, setSignatures] = useState<string[]>([]);
    const [signing, setSigning] = useState(false);
    const [dhivehi, setDhivehi] = useState(false);
    const [missing, setMissing] = useState<string[]>([]);
    const [style, setStyle] = useState<TextStyle>({
        font: 'sans',
        bold: false,
        italic: false,
        color: INKS[0].color,
    });
    const [fileName, setFileName] = useState('edited');
    const [progress, setProgress] = useState<ToolProgress | null>(null);
    const [result, setResult] = useState<ToolResult | null>(null);
    const [changedPages, setChangedPages] = useState<number[]>([]);
    const picker = useRef<HTMLInputElement>(null);
    const column = useRef<HTMLDivElement>(null);
    /** How much of each page is on screen, to place new things in view. */
    const seen = useRef(new Map<number, number>());
    const job = useRef(0);
    const client = pdf?.client ?? null;

    const edits = history.present;
    const changes = countChanges(edits);
    const busy = progress !== null;
    const unsaved = changes > 0 && result === null;

    // The worker holds the PDF; stop it when the tool closes or the file changes.
    useEffect(
        () => () => {
            client?.close();
            stopReading();
        },
        [client],
    );

    useEffect(() => {
        const element = column.current;

        if (!element) {
            return;
        }

        const observer = new ResizeObserver(() => setRoom(element.clientWidth));

        observer.observe(element);

        return () => observer.disconnect();
    }, [pdf]);

    useEffect(() => {
        if (!unsaved) {
            return;
        }

        const warn = (event: BeforeUnloadEvent) => event.preventDefault();

        window.addEventListener('beforeunload', warn);

        return () => window.removeEventListener('beforeunload', warn);
    }, [unsaved]);

    const commit = (next: Edits, group: string | null = null) => {
        setResult(null);
        setChangedPages([]);
        setHistory((current) => change(current, next, group));
    };

    const step = (move: (history: History) => History) => {
        setResult(null);
        setChangedPages([]);
        setSelection(null);
        setHistory(move);
    };

    const open = async (file: File) => {
        if (file.size > MAX_MB * 1024 * 1024) {
            toast.error(`That PDF is over ${MAX_MB} MB.`);

            return;
        }

        setOpening(true);

        const next = startEditor();

        try {
            checkPdf(new Uint8Array(await file.arrayBuffer()));

            const info = await next.request('open', { file });

            if (!info.pages.length || info.pages.length > MAX_PAGES) {
                throw new FileProblem(
                    info.pages.length
                        ? `That PDF has more than ${MAX_PAGES} pages. Split it first.`
                        : 'That PDF has no pages.',
                );
            }

            loadFace('NotoSansThaana-Regular');
            seen.current.clear();
            setPdf({ name: file.name, client: next, info });
            setFileName(
                `${safeFileName(file.name.replace(/\.pdf$/i, ''), 'document')}-edited`,
            );
            setHistory(emptyHistory);
            setSelection(null);
            setMode('select');
            setZoom(1);
            setResult(null);
            setChangedPages([]);
        } catch (error) {
            next.close();
            toast.error(
                error instanceof Error
                    ? error.message
                    : 'This PDF could not be opened.',
            );
        } finally {
            setOpening(false);
        }
    };

    const startOver = () => {
        setPdf(null);
        setHistory(emptyHistory);
        setSelection(null);
        setResult(null);
        setChangedPages([]);
    };

    const onFiles = (list: FileList | File[]) => {
        const files = Array.from(list);
        const document = files.find(isPdf);

        if (!pdf) {
            if (document) {
                void open(document);
            } else {
                toast.error("That isn't a PDF.");
            }

            return;
        }

        // With a PDF open, dropped or pasted images go on the page.
        const images = files.filter((file) => !isPdf(file));

        if (images.length) {
            void addPictures(images);
        } else if (document) {
            toast.error('Start over to edit another PDF.');
        }
    };

    /** The page most in view, and the middle of what's showing of it. */
    const spotInView = () => {
        const index =
            [...seen.current].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
        const page = pdf?.info.pages[index] ?? { width: 595, height: 842 };
        const box = document
            .querySelector(`[data-page="${index}"]`)
            ?.getBoundingClientRect();

        if (!box) {
            return { index, page, x: page.width / 2, y: page.height / 2 };
        }

        const middle = (from: number, to: number, limit: number) =>
            (Math.max(0, from) + Math.min(limit, to)) / 2 - from;

        return {
            index,
            page,
            x:
                (middle(box.left, box.right, window.innerWidth) / box.width) *
                page.width,
            y:
                (middle(box.top, box.bottom, window.innerHeight) / box.height) *
                page.height,
        };
    };

    const select = (item: Item) => setSelection({ kind: 'item', id: item.id });

    const addItem = (item: Item) => {
        commit({ ...edits, items: [...edits.items, item] });
        select(item);
        setMode('select');
    };

    const addPicture = (asset: string, picture: Picture, longest: number) => {
        const { index, page, x, y } = spotInView();

        addItem({
            type: 'image',
            id: newId('image'),
            page: index,
            asset,
            ...placePicture(picture, longest, { x, y }, page),
        });
    };

    const addPictures = async (files: File[]) => {
        for (const file of files.slice(0, 1)) {
            try {
                const picture = await preparePicture(file);
                const asset = newId('asset');

                setPictures((current) => ({ ...current, [asset]: picture }));
                addPicture(asset, picture, 240);
            } catch {
                toast.error(
                    'That picture could not be opened. Try a JPG or PNG.',
                );
            }
        }
    };

    const updateItem = (item: Item, group: string | null = null) =>
        commit(
            {
                ...edits,
                items: edits.items.map((each) =>
                    each.id === item.id ? item : each,
                ),
            },
            group,
        );

    const removeItem = (id: string) => {
        commit({
            ...edits,
            items: edits.items.filter((item) => item.id !== id),
        });
        setSelection(null);
    };

    const duplicate = (item: Item) => {
        const page = pdf?.info.pages[item.page];

        if (page) {
            addItem({ ...nudge(item, 14, 14, page), id: newId(item.type) });
        }
    };

    const copyToAllPages = (item: Item) => {
        if (!pdf || item.type === 'text') {
            return;
        }

        const copies = pdf.info.pages.flatMap((page, index) =>
            index === item.page
                ? []
                : [
                      {
                          ...item,
                          ...moveBox(item, 0, 0, page),
                          id: newId(item.type),
                          page: index,
                      },
                  ],
        );

        commit({ ...edits, items: [...edits.items, ...copies] });
        toast.success(`Added to ${plural(copies.length, 'page', 'pages')}.`);
    };

    /** Leave the panel; text left empty goes away. */
    const finish = (next: Selection = null) => {
        const item =
            selection?.kind === 'item' &&
            !(next?.kind === 'item' && next.id === selection.id)
                ? edits.items.find(({ id }) => id === selection.id)
                : undefined;

        if (item?.type === 'text' && !item.text.trim()) {
            setHistory((current) =>
                change(current, {
                    ...current.present,
                    items: current.present.items.filter(
                        ({ id }) => id !== item.id,
                    ),
                }),
            );
        }

        setMissing([]);
        setSelection(next);
    };

    const checkLetters = (text: string) => {
        const check = ++job.current;

        client?.request('missing', { text }).then(
            (letters) => {
                if (check === job.current) {
                    setMissing(letters);
                }
            },
            () => undefined,
        );
    };

    const editLine = (
        page: number,
        line: PageLine,
        edit: LineEdit | null,
        group: string | null,
    ) => {
        const { [line.id]: _old, ...others } = edits.lines[page] ?? {};
        const same =
            !edit ||
            (edit.text === line.text &&
                JSON.stringify(edit.scan) === JSON.stringify(line.scan));
        const lines = same ? others : { ...others, [line.id]: edit };

        checkLetters(edit?.text ?? '');
        commit(
            { ...edits, lines: { ...edits.lines, [page]: lines } },
            group && `${group}-${page}-${line.id}`,
        );
    };

    const typeOnLine = (page: number, line: PageLine, text: string) => {
        const edit = edits.lines[page]?.[line.id];

        editLine(
            page,
            line,
            {
                text,
                align: edit?.align ?? line.align,
                scan: edit?.scan ?? line.scan,
            },
            'typing',
        );
    };

    const typeInItem = (item: TextItem, text: string) => {
        checkLetters(text);
        updateItem({ ...item, text }, `typing-${item.id}`);
    };

    const save = async () => {
        if (!client || !pdf) {
            return;
        }

        finish();
        setMode('select');
        setProgress({ label: 'Saving your changes…', done: 0, total: 1 });

        const items = edits.items.filter(
            (item) => item.type !== 'text' || item.text.trim(),
        );
        const assets = Object.fromEntries(
            items.flatMap((item) =>
                item.type === 'image' && pictures[item.asset]
                    ? [[item.asset, pictures[item.asset].blob]]
                    : [],
            ),
        );
        const current = ++job.current;

        try {
            const saved = await client.request(
                'save',
                { edits: { ...edits, items }, assets },
                (done, total) =>
                    current === job.current &&
                    setProgress({
                        label: 'Saving your changes…',
                        done,
                        total,
                    }),
            );

            if (current !== job.current) {
                return;
            }

            setChangedPages(saved.changedPages);
            setResult({
                blob: new Blob([saved.bytes], { type: 'application/pdf' }),
                fileName: `${safeFileName(fileName, 'edited')}.pdf`,
                details: plural(pdf.info.pages.length, 'page', 'pages'),
            });
        } catch (error) {
            if (current === job.current) {
                toast.error(
                    error instanceof Error
                        ? error.message
                        : 'Something went wrong while saving.',
                );
            }
        } finally {
            if (current === job.current) {
                setProgress(null);
            }
        }
    };

    // Shortcuts, unless someone is typing.
    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            const target = event.target as HTMLElement;

            if (
                !pdf ||
                busy ||
                signing ||
                target.closest('input, textarea, select, [role="dialog"]')
            ) {
                return;
            }

            const key = event.key.toLowerCase();

            if ((event.metaKey || event.ctrlKey) && key === 'z') {
                event.preventDefault();
                step(event.shiftKey ? redo : undo);

                return;
            }

            const item =
                selection?.kind === 'item'
                    ? edits.items.find(({ id }) => id === selection.id)
                    : undefined;

            if (event.key === 'Escape') {
                setMode('select');
                finish();
            } else if (item) {
                const arrows: Record<string, [number, number]> = {
                    ArrowLeft: [-1, 0],
                    ArrowRight: [1, 0],
                    ArrowUp: [0, -1],
                    ArrowDown: [0, 1],
                };
                const arrow = arrows[event.key];

                if (arrow) {
                    const by = event.shiftKey ? 10 : 1;

                    event.preventDefault();
                    updateItem(
                        nudge(
                            item,
                            arrow[0] * by,
                            arrow[1] * by,
                            pdf.info.pages[item.page],
                        ),
                        `nudge-${item.id}`,
                    );
                } else if (key === 'delete' || key === 'backspace') {
                    event.preventDefault();
                    removeItem(item.id);
                }
            }
        };

        window.addEventListener('keydown', onKey);

        return () => window.removeEventListener('keydown', onKey);
    });

    const onSeen = useCallback((index: number, share: number) => {
        seen.current.set(index, share);
    }, []);
    const onError = useCallback((message: string) => {
        toast.error(message, { id: 'edit-pdf' });
    }, []);

    const widest = Math.max(
        1,
        ...(pdf?.info.pages.map((page) => page.width) ?? []),
    );
    const scale = (room / widest) * zoom;
    const selectedItem =
        selection?.kind === 'item'
            ? edits.items.find(({ id }) => id === selection.id)
            : undefined;

    const panel = (
        page: number,
        line: PageLine | null,
        outcomes: LineOutcomes,
    ) => {
        if (line) {
            return (
                <LinePanel
                    key={`${page}-${line.id}`}
                    line={line}
                    edit={edits.lines[page]?.[line.id]}
                    substituted={outcomes[line.id]?.substituted}
                    missing={missing}
                    dhivehi={dhivehi}
                    onDhivehi={setDhivehi}
                    onChange={(edit, group) =>
                        editLine(page, line, edit, group)
                    }
                    onRestore={() => editLine(page, line, null, null)}
                    onDone={() => finish()}
                />
            );
        }

        if (selectedItem?.type === 'text') {
            return (
                <TextItemPanel
                    key={selectedItem.id}
                    item={selectedItem}
                    missing={missing}
                    dhivehi={dhivehi}
                    onDhivehi={setDhivehi}
                    onChange={(patch, group) => {
                        const next = { ...selectedItem, ...patch };

                        if (patch.text !== undefined) {
                            checkLetters(patch.text);
                        }

                        setStyle({
                            font: next.font,
                            bold: next.bold,
                            italic: next.italic,
                            color: next.color,
                        });
                        updateItem(next, `${group}-${next.id}`);
                    }}
                    onDuplicate={() => duplicate(selectedItem)}
                    onDelete={() => removeItem(selectedItem.id)}
                    onDone={() => finish()}
                />
            );
        }

        return (
            selectedItem && (
                <div className="flex items-center gap-0.5">
                    {selectedItem.type === 'cover' && (
                        <ColorPicker
                            label="Cover colour"
                            value={selectedItem.color}
                            choices={[
                                {
                                    name: 'White',
                                    color: { r: 255, g: 255, b: 255 },
                                },
                                { name: 'Black', color: { r: 0, g: 0, b: 0 } },
                            ]}
                            onChange={(color) =>
                                updateItem(
                                    { ...selectedItem, color },
                                    `color-${selectedItem.id}`,
                                )
                            }
                        />
                    )}
                    {pdf && pdf.info.pages.length > 1 && (
                        <IconButton
                            label="Copy to every page"
                            onClick={() => copyToAllPages(selectedItem)}
                        >
                            <Files />
                        </IconButton>
                    )}
                    <IconButton
                        label="Duplicate"
                        onClick={() => duplicate(selectedItem)}
                    >
                        <Copy />
                    </IconButton>
                    <IconButton
                        label="Delete"
                        onClick={() => removeItem(selectedItem.id)}
                    >
                        <Trash2 />
                    </IconButton>
                    <Button
                        onClick={() => finish()}
                        className="ml-1 h-9 rounded-full px-4 pointer-coarse:h-11"
                    >
                        Done
                    </Button>
                </div>
            )
        );
    };

    return (
        <>
            <Head title="Edit PDF" />

            <ToolShell
                title="Edit PDF"
                description="Change the words in a PDF, add text in English or Dhivehi, sign it, or cover things up."
                noun="a PDF"
                accept="application/pdf,.pdf"
                emptyHint={
                    opening
                        ? 'Opening your PDF…'
                        : `One PDF, up to ${MAX_MB} MB. Scans work too.`
                }
                hasFiles={pdf !== null}
                busy={busy || opening}
                onFiles={onFiles}
                settingsTitle="Save"
                actions={
                    <ToolActions
                        label={
                            changes
                                ? `Save ${plural(changes, 'change', 'changes')}`
                                : 'Nothing changed yet'
                        }
                        disabled={!changes}
                        progress={progress}
                        result={result}
                        onRun={save}
                        onCancel={() => {
                            // The worker finishes on its own; ignore its answer.
                            job.current++;
                            setProgress(null);
                        }}
                        onStartOver={startOver}
                    />
                }
                settings={
                    <>
                        <FileNameField
                            value={fileName}
                            extension="pdf"
                            onChange={(value) => {
                                setResult(null);
                                setFileName(value);
                            }}
                        />
                        {pdf?.info.signed && (
                            <p className="rounded-xl bg-secondary px-4 py-3 text-sm">
                                This PDF has a digital signature. Saving changes
                                makes that signature invalid.
                            </p>
                        )}
                        {changedPages.length > 0 && (
                            <p
                                className="rounded-xl bg-brand-soft px-4 py-3 text-sm text-brand-ink"
                                role="alert"
                            >
                                Page{' '}
                                {changedPages
                                    .map((page) => page + 1)
                                    .join(', ')}{' '}
                                came out a little different from what you see
                                here. Check the saved PDF before you send it.
                            </p>
                        )}
                        <ul className="list-disc space-y-1.5 pl-4 text-xs text-muted-foreground">
                            <li>Click a line of text and type to change it.</li>
                            <li>
                                On scans and photos the words are read for you,
                                on this device. Check them before you save.
                            </li>
                            <li>
                                A cover also removes the words and pixels under
                                it from the saved PDF.
                            </li>
                        </ul>
                    </>
                }
            >
                {() =>
                    pdf && (
                        <>
                            <Toolbar
                                mode={mode}
                                onMode={(next) => {
                                    finish();
                                    setMode(next);
                                }}
                                onSignature={() => {
                                    finish();
                                    setSigning(true);
                                }}
                                onPicture={() => {
                                    finish();
                                    picker.current?.click();
                                }}
                                canUndo={history.past.length > 0}
                                canRedo={history.future.length > 0}
                                onUndo={() => step(undo)}
                                onRedo={() => step(redo)}
                                zoom={zoom}
                                onZoom={setZoom}
                                disabled={busy}
                            />
                            <div ref={column} className="!mt-4">
                                <div
                                    className={
                                        zoom > 1
                                            ? 'overflow-x-auto pb-6'
                                            : undefined
                                    }
                                >
                                    <div
                                        inert={busy}
                                        className="min-w-0 space-y-5"
                                    >
                                        {room > 0 &&
                                            pdf.info.pages.map(
                                                (page, index) => (
                                                    <PageView
                                                        key={index}
                                                        client={pdf.client}
                                                        index={index}
                                                        page={page}
                                                        scale={scale}
                                                        mode={mode}
                                                        lineEdits={
                                                            edits.lines[
                                                                index
                                                            ] ?? {}
                                                        }
                                                        items={edits.items.filter(
                                                            (item) =>
                                                                item.page ===
                                                                index,
                                                        )}
                                                        pictures={pictures}
                                                        selection={selection}
                                                        dhivehi={dhivehi}
                                                        onItemText={typeInItem}
                                                        onEditLine={(
                                                            line,
                                                            text,
                                                        ) =>
                                                            typeOnLine(
                                                                index,
                                                                line,
                                                                text,
                                                            )
                                                        }
                                                        onDone={() => finish()}
                                                        onSelect={finish}
                                                        onItem={(item) =>
                                                            updateItem(item)
                                                        }
                                                        onPlaceText={(
                                                            x,
                                                            y,
                                                            size,
                                                        ) =>
                                                            addItem({
                                                                type: 'text',
                                                                id: newId(
                                                                    'text',
                                                                ),
                                                                page: index,
                                                                x,
                                                                y,
                                                                text: '',
                                                                size,
                                                                ...style,
                                                            })
                                                        }
                                                        onCover={(box, color) =>
                                                            addItem({
                                                                type: 'cover',
                                                                id: newId(
                                                                    'cover',
                                                                ),
                                                                page: index,
                                                                color,
                                                                ...box,
                                                            })
                                                        }
                                                        onSeen={onSeen}
                                                        onError={onError}
                                                        panel={(
                                                            line,
                                                            outcomes,
                                                        ) =>
                                                            panel(
                                                                index,
                                                                line,
                                                                outcomes,
                                                            )
                                                        }
                                                    />
                                                ),
                                            )}
                                    </div>
                                </div>
                            </div>
                            <input
                                ref={picker}
                                type="file"
                                accept="image/*,.heic,.heif"
                                className="sr-only"
                                tabIndex={-1}
                                aria-hidden="true"
                                data-testid="picture-file"
                                onChange={(event) => {
                                    void addPictures(
                                        Array.from(event.target.files ?? []),
                                    );
                                    event.target.value = '';
                                }}
                            />
                            <SignatureDialog
                                open={signing}
                                onOpenChange={setSigning}
                                recent={signatures.flatMap((id) =>
                                    pictures[id]
                                        ? [{ id, picture: pictures[id] }]
                                        : [],
                                )}
                                onUse={(picture) => {
                                    const asset = newId('asset');

                                    setPictures((current) => ({
                                        ...current,
                                        [asset]: picture,
                                    }));
                                    setSignatures((list) =>
                                        [asset, ...list].slice(0, 4),
                                    );
                                    setSigning(false);
                                    addPicture(asset, picture, 170);
                                }}
                                onReuse={(id) => {
                                    setSigning(false);
                                    addPicture(id, pictures[id], 170);
                                }}
                            />
                        </>
                    )
                }
            </ToolShell>

            {opening && (
                <div
                    className="pointer-events-none fixed inset-0 z-40 flex items-center justify-center bg-background/60"
                    role="status"
                    aria-label="Opening your PDF"
                >
                    <Spinner className="size-10 text-brand" />
                </div>
            )}
        </>
    );
}
