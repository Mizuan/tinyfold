import type { PointerEvent, ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';
import type { EditorClient } from './client';
import { toHex } from './controls';
import { isRtl } from './direction';
import { cssFont, familyOf, loadFace } from './font-faces';
import type { FontFile } from './fonts';
import { InlineText, useBaseline } from './inline-text';
import ItemBox from './item-box';
import { readText } from './ocr';
import { lineHeight } from './row-height';
import { scanLines, toGreyscale } from './scan-lines';
import type { Measure } from './scan-lines';
import type {
    Box,
    Color,
    CoverItem,
    Item,
    LineEdit,
    LineEdits,
    LineOutcomes,
    PageInfo,
    PageLine,
    TextItem,
} from './types';

export type Mode = 'select' | 'text' | 'cover';

export type Selection =
    | { kind: 'line'; page: number; id: string }
    | { kind: 'item'; id: string }
    | null;

const NO_COVERS: CoverItem[] = [];

/** Pages start loading this far before they scroll into view. */
const AHEAD = '900px 0px';
const PANEL_WIDTH = 400;
/** Pages with fewer lines of real text than this are checked for scans. */
const FEW_LINES = 3;

const MEASURED: FontFile[] = [
    'LiberationSans-Regular',
    'LiberationSerif-Regular',
    'NotoSansThaana-Regular',
];

/** Measures the ink of words in the fonts that stand in for scanned text. */
async function measurer(): Promise<Measure> {
    MEASURED.forEach(loadFace);
    await Promise.all(
        MEASURED.map((file) =>
            document.fonts.load(`100px "${familyOf(file)}"`),
        ),
    );

    const context = new OffscreenCanvas(1, 1).getContext('2d');

    return (text, file) => {
        if (!context) {
            return 0;
        }

        context.font = `100px "${familyOf(file)}"`;

        const ink = context.measureText(text);

        return (ink.actualBoundingBoxLeft + ink.actualBoundingBoxRight) / 100;
    };
}

const overlaps = (a: Box, b: Box) =>
    a.x < b.x + b.width &&
    b.x < a.x + a.width &&
    a.y < b.y + b.height &&
    b.y < a.y + a.height;

/** A line's words placed on the page, editable or not. */
function PlacedLine({
    line,
    edit,
    scale,
    dhivehi,
    editable,
    hidden = false,
    onChange,
    onDone,
}: {
    line: PageLine;
    edit: LineEdit | undefined;
    scale: number;
    dhivehi: boolean;
    editable: boolean;
    /** Until the page is redrawn without the old words. */
    hidden?: boolean;
    onChange?: (text: string) => void;
    onDone?: () => void;
}) {
    const text = edit?.text ?? line.text;
    const align = edit?.align ?? line.align;
    const scan = edit?.scan ?? line.scan;
    const style = scan
        ? { font: scan.font, bold: scan.bold, italic: false }
        : line.style;
    const size = (scan?.size ?? line.size) * scale;
    const rtl = line.rtl || isRtl(text);
    const family = cssFont(style.font, style, text || line.text);
    const height = lineHeight(rtl);
    const baseline = useBaseline(family, height);
    const { start, end } = line;
    const anchor =
        align === 'right'
            ? end
            : align === 'center'
              ? { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 }
              : start;
    const angle = Math.atan2(end.y - start.y, end.x - start.x);
    const shift = align === 'right' ? -100 : align === 'center' ? -50 : 0;

    return (
        <div
            className={cn(
                'absolute rounded-[2px]',
                editable && 'outline-2 outline-offset-2 outline-brand/70',
            )}
            style={{
                left: anchor.x * scale,
                top: anchor.y * scale,
                transformOrigin: '0 0',
                transform: `rotate(${angle}rad) translate(${shift}%, ${-baseline * size}px)`,
            }}
        >
            <InlineText
                label={`Words on this line, was: ${line.text}`}
                value={text}
                multiline={false}
                dhivehi={dhivehi}
                editable={editable}
                onChange={onChange}
                onDone={onDone}
                style={{
                    fontFamily: family,
                    fontSize: size,
                    lineHeight: height,
                    fontWeight: style.bold ? 700 : 400,
                    fontStyle: style.italic ? 'italic' : 'normal',
                    color: hidden
                        ? 'transparent'
                        : toHex(scan?.color ?? line.color),
                    caretColor: toHex(scan?.color ?? line.color),
                    textAlign: align,
                }}
            />
        </div>
    );
}

/**
 * One page: drawn by the same engine that saves it, with a button over every
 * line of text and the added things on top.
 */
export default function PageView({
    client,
    index,
    page,
    scale,
    mode,
    lineEdits,
    items,
    pictures,
    selection,
    dhivehi,
    onSelect,
    onItem,
    onItemText,
    onEditLine,
    onDone,
    onPlaceText,
    onCover,
    onSeen,
    onError,
    panel,
}: {
    client: EditorClient;
    index: number;
    page: PageInfo;
    /** Screen pixels per point. */
    scale: number;
    mode: Mode;
    lineEdits: LineEdits;
    /** This page's items. */
    items: Item[];
    pictures: Record<string, { url: string }>;
    selection: Selection;
    /** Type Dhivehi with an English keyboard. */
    dhivehi: boolean;
    onSelect: (selection: Selection) => void;
    onItem: (item: Item) => void;
    onItemText: (item: TextItem, text: string) => void;
    onEditLine: (line: PageLine, text: string) => void;
    /** Finish typing. */
    onDone: () => void;
    onPlaceText: (x: number, y: number, size: number) => void;
    onCover: (box: Box, color: Color) => void;
    /** Tells the editor how much of the page is on screen. */
    onSeen: (index: number, share: number) => void;
    onError: (message: string) => void;
    /** What to show beside the selected thing. */
    panel: (line: PageLine | null, outcomes: LineOutcomes) => ReactNode;
}) {
    const frame = useRef<HTMLDivElement>(null);
    const canvas = useRef<HTMLCanvasElement>(null);
    const panelFrame = useRef<HTMLDivElement>(null);
    const [near, setNear] = useState(false);
    const [drawn, setDrawn] = useState(false);
    const [lines, setLines] = useState<PageLine[] | null>(null);
    const [read, setRead] = useState<PageLine[] | null>(null);
    const reading = useRef(false);
    /** The line drawn without its words in the picture on screen. */
    const [blanked, setBlanked] = useState<string | null>(null);
    const [outcomes, setOutcomes] = useState<LineOutcomes>({});
    const [dragging, setDragging] = useState<string | null>(null);
    const [band, setBand] = useState<Box | null>(null);
    const bandStart = useRef<{ x: number; y: number } | null>(null);
    const width = page.width * scale;
    const height = page.height * scale;

    const all = [...(lines ?? []), ...(read ?? [])];
    const editing =
        selection?.kind === 'line' && selection.page === index
            ? (all.find(({ id }) => id === selection.id) ?? null)
            : null;
    // The line being typed on is drawn by the browser, so the page leaves it out.
    const drawnEdits: LineEdits = editing
        ? {
              ...lineEdits,
              [editing.id]: {
                  text: '',
                  align: editing.align,
                  scan: editing.scan,
              },
          }
        : lineEdits;

    const found = items.filter(
        (item): item is CoverItem =>
            item.type === 'cover' && item.id !== dragging,
    );
    const covers = found.length ? found : NO_COVERS;
    // Only what changes the drawing; moving a picture doesn't redraw the page.
    const drawing = JSON.stringify([drawnEdits, covers, editing?.id ?? null]);

    useEffect(() => {
        const element = frame.current;

        if (!element) {
            return;
        }

        const nearby = new IntersectionObserver(
            ([entry]) => setNear(entry.isIntersecting),
            { rootMargin: AHEAD },
        );
        const visible = new IntersectionObserver(
            ([entry]) =>
                onSeen(
                    index,
                    entry.intersectionRect.height *
                        entry.intersectionRect.width,
                ),
            { threshold: [0, 0.1, 0.25, 0.5, 0.75, 1] },
        );

        nearby.observe(element);
        visible.observe(element);

        return () => {
            nearby.disconnect();
            visible.disconnect();
        };
    }, [index, onSeen]);

    const wantsLines = near && lines === null;

    useEffect(() => {
        if (!wantsLines) {
            return;
        }

        let current = true;

        client.request('lines', { page: index }).then(
            (value) => current && setLines(value),
            (error: Error) => current && onError(error.message),
        );

        return () => {
            current = false;
        };
    }, [client, index, wantsLines, onError]);

    const wantsReading =
        near && lines !== null && lines.length < FEW_LINES && read === null;

    useEffect(() => {
        if (!wantsReading || reading.current) {
            return;
        }

        reading.current = true;

        // Reading takes a while, so it carries on even if the page scrolls away.
        void client
            .request('scan', { page: index })
            .then(async (picture) => {
                if (!picture) {
                    return [];
                }

                const [found, measure] = await Promise.all([
                    readText(toGreyscale(picture)),
                    measurer(),
                ]);

                return scanLines(
                    found,
                    picture,
                    picture.width / page.width,
                    measure,
                ).filter(
                    (scanned) =>
                        !lines?.some((line) => overlaps(line.box, scanned.box)),
                );
            })
            .then(setRead, () => {
                setRead([]);
                onError(
                    `The words on page ${index + 1} could not be read. You can still cover them and type over them.`,
                );
            });
    }, [client, index, page.width, lines, wantsReading, onError]);

    useEffect(() => {
        const element = canvas.current;

        if (!near || !element) {
            return;
        }

        let current = true;
        const density = Math.min(window.devicePixelRatio || 1, 2.5);
        const [edits, hidden, blank] = JSON.parse(drawing) as [
            LineEdits,
            CoverItem[],
            string | null,
        ];
        // A short wait lets fast typing settle into one drawing.
        const timer = setTimeout(() => {
            client
                .request('render', {
                    page: index,
                    scale: scale * density,
                    lines: edits,
                    covers: hidden,
                })
                .then(
                    ({ bitmap, outcomes: next }) => {
                        if (!current) {
                            return;
                        }

                        element.width = bitmap.width;
                        element.height = bitmap.height;
                        element
                            .getContext('2d')
                            ?.putImageData(
                                new ImageData(
                                    bitmap.data,
                                    bitmap.width,
                                    bitmap.height,
                                ),
                                0,
                                0,
                            );
                        setOutcomes(next);
                        setBlanked(blank);
                        setDrawn(true);
                    },
                    (error: Error) => current && onError(error.message),
                );
        }, 80);

        return () => {
            current = false;
            clearTimeout(timer);
        };
    }, [client, index, near, scale, drawing, onError]);

    // Far-off pages give their memory back.
    useEffect(() => {
        const element = canvas.current;

        if (near || !element) {
            return;
        }

        element.width = 0;
        element.height = 0;

        return () => setDrawn(false);
    }, [near]);

    const pointOf = (event: PointerEvent) => {
        const box = frame.current?.getBoundingClientRect();

        return {
            x: Math.min(
                page.width,
                Math.max(0, (event.clientX - (box?.left ?? 0)) / scale),
            ),
            y: Math.min(
                page.height,
                Math.max(0, (event.clientY - (box?.top ?? 0)) / scale),
            ),
        };
    };

    const down = (event: PointerEvent) => {
        if (event.button !== 0) {
            return;
        }

        if (mode === 'cover') {
            event.currentTarget.setPointerCapture(event.pointerId);
            bandStart.current = pointOf(event);
        } else if (mode === 'select') {
            onSelect(null);
        }
    };

    const move = (event: PointerEvent) => {
        const start = bandStart.current;

        if (start) {
            const at = pointOf(event);

            setBand({
                x: Math.min(start.x, at.x),
                y: Math.min(start.y, at.y),
                width: Math.abs(at.x - start.x),
                height: Math.abs(at.y - start.y),
            });
        }
    };

    const up = (event: PointerEvent) => {
        if (mode === 'text' && event.type === 'pointerup') {
            const { x, y } = pointOf(event);
            const size = nearbySize(lines ?? [], y);

            onPlaceText(x, Math.max(0, y - size * 0.7), size);
        } else if (
            bandStart.current &&
            band &&
            event.type === 'pointerup' &&
            band.width > 3 &&
            band.height > 3
        ) {
            onCover(band, paperColor(canvas.current, band, page));
        }

        bandStart.current = null;
        setBand(null);
    };

    /** An edited line can be wider or narrower than it was. */
    const boxOf = (each: PageLine) =>
        (lineEdits[each.id] && outcomes[each.id]?.box) || each.box;

    const line = editing;
    // A line just finished stays on show until the page is redrawn with it.
    const ghost =
        blanked && blanked !== editing?.id
            ? (all.find(({ id }) => id === blanked) ?? null)
            : null;
    const item =
        selection?.kind === 'item'
            ? (items.find(({ id }) => id === selection.id) ?? null)
            : null;
    const anchor: Box | null = line
        ? boxOf(line)
        : item && item.id !== dragging
          ? item.type === 'text'
              ? {
                    x: item.x,
                    y: item.y,
                    width: 0,
                    height:
                        item.size * 1.5 * (item.text.split('\n').length || 1),
                }
              : item
          : null;
    const anchored = line
        ? `line-${line.id}`
        : anchor && item
          ? `item-${item.id}`
          : null;

    useEffect(() => {
        if (anchored) {
            panelFrame.current?.scrollIntoView({
                block: 'nearest',
                behavior: 'smooth',
            });
        }
    }, [anchored]);

    const panelWidth = Math.min(PANEL_WIDTH, width);
    const above =
        anchor !== null &&
        anchor.y + anchor.height / 2 > page.height * 0.55 &&
        anchor.y * scale > 220;

    return (
        <div
            className={cn('relative mx-auto', anchor && 'z-10')}
            style={{ width, height }}
        >
            <div
                ref={frame}
                data-page={index}
                data-drawn={drawn}
                onPointerDown={down}
                onPointerMove={move}
                onPointerUp={up}
                onPointerCancel={up}
                className={cn(
                    'relative size-full bg-white shadow-[0_1px_4px_rgb(20_22_27/0.2)] ring-1 ring-black/5',
                    mode === 'text' && 'cursor-text',
                    mode === 'cover' && 'cursor-crosshair touch-none',
                )}
            >
                <canvas
                    ref={canvas}
                    aria-label={`Page ${index + 1}`}
                    role="img"
                    className="absolute inset-0 size-full"
                />
                {!drawn && (
                    <span className="absolute inset-0 flex items-center justify-center text-black/40">
                        <Spinner className="size-6" />
                    </span>
                )}

                <div
                    className={cn(
                        'absolute inset-0 overflow-hidden',
                        mode !== 'select' && 'pointer-events-none',
                    )}
                >
                    {all.map((each) => {
                        const box = boxOf(each);

                        if (each === line) {
                            return null;
                        }

                        return (
                            <button
                                key={each.id}
                                type="button"
                                data-line={each.text}
                                data-scanned={each.scan ? 'true' : undefined}
                                aria-label={`Edit: ${each.text}`}
                                onPointerDown={(event) =>
                                    event.stopPropagation()
                                }
                                onClick={() =>
                                    onSelect({
                                        kind: 'line',
                                        page: index,
                                        id: each.id,
                                    })
                                }
                                className={cn(
                                    'absolute cursor-text rounded-[3px] transition-colors outline-none hover:bg-brand/12 hover:ring-1 hover:ring-brand/60 focus-visible:ring-2 focus-visible:ring-brand',
                                    lineEdits[each.id] && 'bg-brand/6',
                                    lineEdits[each.id]?.text === '' &&
                                        'border border-dashed border-brand/60 bg-transparent',
                                    each === line &&
                                        'bg-brand/10 ring-2 ring-brand hover:ring-2',
                                )}
                                style={{
                                    left: box.x * scale - 2,
                                    top: box.y * scale - 1,
                                    width: box.width * scale + 4,
                                    height: box.height * scale + 2,
                                }}
                            />
                        );
                    })}
                </div>

                <div className={cn(mode !== 'select' && 'pointer-events-none')}>
                    {items.map((each) => (
                        <ItemBox
                            key={each.id}
                            item={each}
                            page={page}
                            scale={scale}
                            selected={each === item}
                            picture={
                                each.type === 'image'
                                    ? pictures[each.asset]?.url
                                    : undefined
                            }
                            onSelect={() =>
                                onSelect({ kind: 'item', id: each.id })
                            }
                            onDragging={(active) =>
                                setDragging(active ? each.id : null)
                            }
                            onChange={onItem}
                            dhivehi={dhivehi}
                            onText={(text) =>
                                each.type === 'text' && onItemText(each, text)
                            }
                            onDone={onDone}
                        />
                    ))}
                </div>

                {ghost && (
                    <div className="pointer-events-none">
                        <PlacedLine
                            line={ghost}
                            edit={lineEdits[ghost.id]}
                            scale={scale}
                            dhivehi={false}
                            editable={false}
                        />
                    </div>
                )}
                {line && (
                    <PlacedLine
                        key={line.id}
                        line={line}
                        edit={lineEdits[line.id]}
                        scale={scale}
                        dhivehi={dhivehi}
                        editable
                        hidden={blanked !== line.id}
                        onChange={(text) => onEditLine(line, text)}
                        onDone={onDone}
                    />
                )}
                {wantsReading && (
                    <span
                        role="status"
                        className="pointer-events-none absolute top-3 right-3 flex items-center gap-2 rounded-full bg-black/75 px-3 py-1.5 text-xs font-medium text-white"
                    >
                        <Spinner className="size-3.5" />
                        Reading the words…
                    </span>
                )}

                {band && (
                    <span
                        className="pointer-events-none absolute border-2 border-brand bg-brand/10"
                        style={{
                            left: band.x * scale,
                            top: band.y * scale,
                            width: band.width * scale,
                            height: band.height * scale,
                        }}
                    />
                )}
            </div>

            {anchor && (
                <div
                    ref={panelFrame}
                    role="dialog"
                    aria-label="Edit"
                    data-panel
                    className="absolute scroll-mt-48 scroll-mb-32 rounded-2xl border border-border bg-popover p-3 text-popover-foreground shadow-[0_8px_30px_rgb(20_22_27/0.22)]"
                    style={{
                        width:
                            item && item.type !== 'text' ? 'auto' : panelWidth,
                        left: Math.max(
                            0,
                            Math.min(anchor.x * scale, width - panelWidth),
                        ),
                        ...(above
                            ? { bottom: height - anchor.y * scale + 14 }
                            : { top: (anchor.y + anchor.height) * scale + 14 }),
                    }}
                >
                    {panel(line, outcomes)}
                </div>
            )}
        </div>
    );
}

/** The size of the closest line, so new text fits in. */
function nearbySize(lines: PageLine[], y: number): number {
    const closest = lines.reduce<PageLine | null>(
        (best, line) =>
            !best || Math.abs(line.box.y - y) < Math.abs(best.box.y - y)
                ? line
                : best,
        null,
    );

    return closest
        ? Math.min(48, Math.max(7, Math.round(closest.size * 2) / 2))
        : 12;
}

/** The colour around a box, so a cover blends into scanned paper. */
function paperColor(
    canvas: HTMLCanvasElement | null,
    box: Box,
    page: PageInfo,
): Color {
    const context = canvas?.getContext('2d');

    if (!canvas?.width || !context) {
        return { r: 255, g: 255, b: 255 };
    }

    const zoom = canvas.width / page.width;
    const left = Math.max(0, Math.floor(box.x * zoom) - 1);
    const top = Math.max(0, Math.floor(box.y * zoom) - 1);
    const width = Math.min(
        canvas.width - left,
        Math.ceil(box.width * zoom) + 2,
    );
    const height = Math.min(
        canvas.height - top,
        Math.ceil(box.height * zoom) + 2,
    );
    const { data } = context.getImageData(left, top, width, height);
    const edge: number[][] = [];

    for (let y = 0; y < height; y++) {
        const wholeRow = y === 0 || y === height - 1;

        for (let x = 0; x < width; x += wholeRow ? 1 : Math.max(1, width - 1)) {
            const i = (y * width + x) * 4;

            edge.push([data[i], data[i + 1], data[i + 2]]);
        }
    }

    const middle = (channel: number) =>
        edge.map((pixel) => pixel[channel]).sort((a, b) => a - b)[
            Math.floor(edge.length / 2)
        ];

    return { r: middle(0), g: middle(1), b: middle(2) };
}
