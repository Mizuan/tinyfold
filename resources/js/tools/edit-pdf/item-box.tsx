import { GripVertical } from 'lucide-react';
import type { PointerEvent } from 'react';
import { useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import { toHex } from './controls';
import { isRtl } from './direction';
import { cssFont } from './font-faces';
import { InlineText } from './inline-text';
import { moveBox, resizeBox } from './place';
import type { Corner } from './place';
import { lineHeight } from './row-height';
import type { Item, PageInfo } from './types';

const CORNERS: { corner: Corner; className: string }[] = [
    { corner: 'nw', className: 'top-0 left-0 cursor-nwse-resize' },
    { corner: 'ne', className: 'top-0 left-full cursor-nesw-resize' },
    { corner: 'sw', className: 'top-full left-0 cursor-nesw-resize' },
    { corner: 'se', className: 'top-full left-full cursor-nwse-resize' },
];

/** Screen pixels a pointer may wander before a tap becomes a drag. */
const SLOP = 4;

const NAMES = { text: 'Text', image: 'Picture', cover: 'Cover' };

type Drag = {
    x: number;
    y: number;
    corner: Corner | null;
    moved: boolean;
    from: Item;
};

/** Something added to the page: drag to move it, drag a corner to resize it. */
export default function ItemBox({
    item,
    page,
    scale,
    selected,
    picture,
    onSelect,
    onDragging,
    onChange,
    dhivehi,
    onText,
    onDone,
}: {
    item: Item;
    page: PageInfo;
    /** Screen pixels per point. */
    scale: number;
    selected: boolean;
    /** The picture's address, for images. */
    picture?: string;
    onSelect: () => void;
    onDragging: (dragging: boolean) => void;
    onChange: (item: Item) => void;
    dhivehi: boolean;
    /** New words for added text. */
    onText: (text: string) => void;
    onDone: () => void;
}) {
    const drag = useRef<Drag | null>(null);
    // Where it is while being dragged; saved as one change at the end.
    const [draft, setDraft] = useState<Item | null>(null);
    const shown = draft ?? item;

    const start = (corner: Corner | null) => (event: PointerEvent) => {
        if (event.button !== 0) {
            return;
        }

        event.stopPropagation();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = {
            x: event.clientX,
            y: event.clientY,
            corner,
            moved: false,
            from: item,
        };
    };

    const move = (event: PointerEvent) => {
        const current = drag.current;

        if (!current) {
            return;
        }

        const dx = event.clientX - current.x;
        const dy = event.clientY - current.y;

        if (!current.moved) {
            if (Math.hypot(dx, dy) < SLOP) {
                return;
            }

            current.moved = true;
            onSelect();
            onDragging(true);
        }

        setDraft(
            dragged(current.from, current.corner, dx / scale, dy / scale, page),
        );
    };

    const end = (event: PointerEvent) => {
        const current = drag.current;

        drag.current = null;

        if (!current) {
            return;
        }

        if (current.moved) {
            onDragging(false);

            if (draft && event.type === 'pointerup') {
                onChange(draft);
            }

            setDraft(null);
        } else if (event.type === 'pointerup') {
            onSelect();
        }
    };

    const pointer = {
        onPointerMove: move,
        onPointerUp: end,
        onPointerCancel: end,
    };
    const rtl = shown.type === 'text' && isRtl(shown.text);

    return (
        <div
            role="button"
            tabIndex={0}
            data-item={item.type}
            aria-label={`${NAMES[item.type]}${item.type === 'text' ? `: ${item.text}` : ''}. Arrow keys move it, Delete removes it.`}
            onPointerDown={start(null)}
            {...pointer}
            onKeyDown={(event) => {
                if (
                    event.target === event.currentTarget &&
                    (event.key === 'Enter' || event.key === ' ')
                ) {
                    event.preventDefault();
                    onSelect();
                }
            }}
            onFocus={(event) => {
                if (event.currentTarget.matches(':focus-visible')) {
                    onSelect();
                }
            }}
            className={cn(
                'absolute cursor-move touch-none outline-offset-2 select-none hover:outline-2 hover:outline-brand/50 focus-visible:outline-2 focus-visible:outline-brand',
                selected && 'outline-2 outline-brand hover:outline-brand',
            )}
            style={
                shown.type === 'text'
                    ? {
                          left: shown.x * scale,
                          top: shown.y * scale,
                          transform: rtl ? 'translateX(-100%)' : undefined,
                      }
                    : {
                          left: shown.x * scale,
                          top: shown.y * scale,
                          width: shown.width * scale,
                          height: shown.height * scale,
                      }
            }
        >
            {shown.type === 'text' && (
                <InlineText
                    label="Text"
                    value={shown.text}
                    multiline
                    dhivehi={dhivehi}
                    editable={selected && !draft}
                    placeholder="Type here"
                    onChange={onText}
                    onDone={onDone}
                    className="min-h-[1em] min-w-2"
                    style={{
                        fontFamily: cssFont(shown.font, shown, shown.text),
                        fontSize: shown.size * scale,
                        lineHeight: lineHeight(rtl),
                        color: toHex(shown.color),
                        caretColor: toHex(shown.color),
                    }}
                />
            )}
            {selected && shown.type === 'text' && (
                <span
                    aria-hidden="true"
                    title="Drag to move"
                    onPointerDown={start(null)}
                    {...pointer}
                    className={cn(
                        'absolute -top-1 flex size-6 -translate-y-full touch-none items-center justify-center rounded-md bg-brand text-white shadow-sm pointer-coarse:size-9 [&_svg]:size-4',
                        rtl ? 'right-0' : 'left-0',
                    )}
                >
                    <GripVertical />
                </span>
            )}
            {shown.type === 'image' && picture && (
                <img
                    src={picture}
                    alt=""
                    draggable={false}
                    className="pointer-events-none size-full"
                />
            )}
            {shown.type === 'cover' && (
                <span
                    className="block size-full"
                    style={{ backgroundColor: toHex(shown.color) }}
                />
            )}
            {selected &&
                shown.type !== 'text' &&
                CORNERS.map(({ corner, className }) => (
                    <span
                        key={corner}
                        aria-hidden="true"
                        onPointerDown={start(corner)}
                        {...pointer}
                        className={cn(
                            'absolute flex size-6 -translate-1/2 touch-none items-center justify-center pointer-coarse:size-10',
                            className,
                        )}
                    >
                        <span className="size-3 rounded-full border-2 border-brand bg-white" />
                    </span>
                ))}
        </div>
    );
}

function dragged(
    item: Item,
    corner: Corner | null,
    dx: number,
    dy: number,
    page: PageInfo,
): Item {
    if (item.type === 'text') {
        const spot = moveBox(
            { x: item.x, y: item.y, width: 0, height: item.size },
            dx,
            dy,
            page,
        );

        return { ...item, x: spot.x, y: spot.y };
    }

    return {
        ...item,
        ...(corner
            ? resizeBox(item, corner, dx, dy, page, item.type === 'image')
            : moveBox(item, dx, dy, page)),
    };
}

/** Nudge an item, e.g. with the arrow keys. */
export const nudge = (item: Item, dx: number, dy: number, page: PageInfo) =>
    dragged(item, null, dx, dy, page);
