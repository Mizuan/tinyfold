import type { PointerEvent, ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';
import type { EditorClient } from './client';
import ItemBox from './item-box';
import type {
    Box,
    Color,
    CoverItem,
    Item,
    LineEdits,
    LineOutcomes,
    PageInfo,
    PageLine,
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
    onSelect,
    onItem,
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
    onSelect: (selection: Selection) => void;
    onItem: (item: Item) => void;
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
    const [outcomes, setOutcomes] = useState<LineOutcomes>({});
    const [dragging, setDragging] = useState<string | null>(null);
    const [band, setBand] = useState<Box | null>(null);
    const bandStart = useRef<{ x: number; y: number } | null>(null);
    const width = page.width * scale;
    const height = page.height * scale;

    const found = items.filter(
        (item): item is CoverItem =>
            item.type === 'cover' && item.id !== dragging,
    );
    const covers = found.length ? found : NO_COVERS;
    // Only what changes the drawing; moving a picture doesn't redraw the page.
    const drawing = JSON.stringify([lineEdits, covers]);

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

    useEffect(() => {
        const element = canvas.current;

        if (!near || !element) {
            return;
        }

        let current = true;
        const density = Math.min(window.devicePixelRatio || 1, 2.5);
        const [edits, hidden] = JSON.parse(drawing) as [LineEdits, CoverItem[]];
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

    const line =
        selection?.kind === 'line' && selection.page === index
            ? (lines?.find(({ id }) => id === selection.id) ?? null)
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
                    {lines?.map((each) => {
                        const box = boxOf(each);
                        return (
                            <button
                                key={each.id}
                                type="button"
                                data-line={each.text}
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
                        />
                    ))}
                </div>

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
