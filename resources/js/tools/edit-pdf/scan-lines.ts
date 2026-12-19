import { isRtl } from './direction';
import type { FontFamily, FontFile } from './fonts';
import { fontFile } from './fonts';
import { guessAlign } from './lines';
import type { Bitmap, Box, Color, PageLine } from './types';

type Bounds = { x0: number; y0: number; x1: number; y1: number };

/** The parts of Tesseract's answer that are used, in pixels. */
export type ReadWord = { text: string; confidence: number; bbox: Bounds };

export type ReadLine = {
    text: string;
    confidence: number;
    bbox: Bounds;
    baseline: Bounds;
    rowAttributes: { rowHeight: number; ascenders: number; descenders: number };
    words: ReadWord[];
};

/** Width of text at a size of 1, in a font file. */
export type Measure = (text: string, file: FontFile) => number;

/** A wider gap between words than this, in ems, starts a new column. */
const COLUMN_GAP = 1.5;
/** Rows are about this share of the font size, from ascenders to descenders. */
const ROW_SHARE = 0.92;
/** x-heights of the fonts that stand in for scanned text, in ems. */
const X_HEIGHT: Partial<Record<FontFamily, number>> = {
    sans: 0.528,
    serif: 0.459,
};
/** Ink that covers more of its box than this is probably bold. */
const BOLD_INK = 0.3;
const LETTER = /[\p{L}\p{N}]/u;
/** A table's lines can come out as words of their own. */
const TABLE_LINE = /^[|¦[\]]+$/;
/** Specks of dirt or edges of lines, read as marks at the ends of a column. */
const SPECK = /^[`´'"^~_,.]+$/;

const median = (values: number[]) =>
    [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;

const toBox = ({ x0, y0, x1, y1 }: Bounds, scale: number): Box => ({
    x: x0 / scale,
    y: y0 / scale,
    width: (x1 - x0) / scale,
    height: (y1 - y0) / scale,
});

const union = (all: Bounds[]): Bounds => ({
    x0: Math.min(...all.map((b) => b.x0)),
    y0: Math.min(...all.map((b) => b.y0)),
    x1: Math.max(...all.map((b) => b.x1)),
    y1: Math.max(...all.map((b) => b.y1)),
});

const brightness = (data: ArrayLike<number>, i: number) =>
    data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114;

/** The paper's colour around a box and the ink's colour inside it. */
function colours(image: Bitmap, { x0, y0, x1, y1 }: Bounds) {
    const { width, height, data } = image;
    const clamp = (value: number, max: number) =>
        Math.min(max - 1, Math.max(0, Math.round(value)));
    const ring: number[] = [];
    const inside: number[] = [];
    const margin = Math.max(2, (y1 - y0) * 0.15);

    for (
        let y = clamp(y0 - margin, height);
        y <= clamp(y1 + margin, height);
        y++
    ) {
        for (
            let x = clamp(x0 - margin, width);
            x <= clamp(x1 + margin, width);
            x++
        ) {
            const i = (y * width + x) * 4;
            const within = x >= x0 && x <= x1 && y >= y0 && y <= y1;

            (within ? inside : ring).push(i);
        }
    }

    const average = (pixels: number[]): Color => {
        const total = { r: 0, g: 0, b: 0 };

        for (const i of pixels) {
            total.r += data[i];
            total.g += data[i + 1];
            total.b += data[i + 2];
        }

        const count = Math.max(1, pixels.length);

        return {
            r: Math.round(total.r / count),
            g: Math.round(total.g / count),
            b: Math.round(total.b / count),
        };
    };

    const byLight = (pixels: number[]) =>
        [...pixels].sort((a, b) => brightness(data, a) - brightness(data, b));
    const lightRing = byLight(ring);
    // The brighter half of the ring, so table lines and nearby words don't count.
    const paper = average(lightRing.slice(Math.floor(lightRing.length / 2)));
    const paperLight = brightness([paper.r, paper.g, paper.b], 0);
    const darkInside = byLight(inside);
    const darkest = brightness(data, darkInside[0] ?? 0);
    const middle = (paperLight + darkest) / 2;
    const strokes = darkInside.filter((i) => brightness(data, i) < middle);
    // The darker half of the strokes: their edges blend into the paper.
    const ink = average(
        strokes.slice(0, Math.max(1, Math.ceil(strokes.length / 2))),
    );
    const inked = strokes.length / Math.max(1, inside.length);

    return { paper, ink, inked };
}

/** Split a line at table lines and wide gaps, where a new column starts. */
function columns(line: ReadLine, size: number): ReadWord[][] {
    const words = line.words.filter((word) => word.text.trim());
    const byPosition = [...words].sort((a, b) => a.bbox.x0 - b.bbox.x0);
    const groups: Set<ReadWord>[] = [];
    let border = true;

    byPosition.forEach((word, i) => {
        const before = byPosition[i - 1];

        if (TABLE_LINE.test(word.text.trim())) {
            border = true;

            return;
        }

        if (
            border ||
            !before ||
            word.bbox.x0 - before.bbox.x1 > size * COLUMN_GAP
        ) {
            groups.push(new Set());
        }

        border = false;
        groups.at(-1)?.add(word);
    });

    for (const group of groups) {
        const ordered = [...group];

        for (const word of [ordered[0], ordered.at(-1)]) {
            if (word && SPECK.test(word.text.trim())) {
                group.delete(word);
            }
        }
    }

    // Words keep Tesseract's order, which is reading order for Dhivehi too.
    return groups
        .filter((group) => group.size > 0)
        .map((group) => words.filter((word) => group.has(word)));
}

/** The size and font that best fit words of a known width and x-height. */
function fit(
    text: string,
    width: number,
    xHeight: number,
    rowSize: number,
    measure: Measure,
): { size: number; font: FontFamily } {
    // Rows can take in table lines, so their height only guards against misreads.
    const within = (size: number) =>
        Math.min(rowSize * 1.6, Math.max(rowSize * 0.5, size));
    const sizeIn = (file: FontFile) => {
        const em = measure(text, file);

        return em > 0 ? within(width / em) : rowSize;
    };

    if (isRtl(text)) {
        return {
            size: sizeIn(
                fontFile('sans', { bold: false, italic: false }, true),
            ),
            font: 'sans',
        };
    }

    const [best] = (['sans', 'serif'] as const)
        .map((font) => {
            const size = sizeIn(
                fontFile(font, { bold: false, italic: false }, false),
            );

            return {
                font,
                size,
                miss: Math.abs((X_HEIGHT[font] ?? 0.5) * size - xHeight),
            };
        })
        .sort((a, b) => a.miss - b.miss);

    return { size: best.size, font: best.font };
}

/**
 * Turn what Tesseract read on a page into lines that can be typed over.
 * `image` is the page it read, drawn at `scale` pixels per point.
 */
export function scanLines(
    found: ReadLine[],
    image: Bitmap,
    scale: number,
    measure: Measure,
): PageLine[] {
    const rows = found.filter(
        (line) => LETTER.test(line.text) && line.rowAttributes.rowHeight > 0,
    );
    const usual = median(rows.map((line) => line.rowAttributes.rowHeight));
    const parts = rows
        // Loose vowel signs and specks come out as rows of their own.
        .filter((line) => line.rowAttributes.rowHeight > usual * 0.45)
        .flatMap((line) => {
            const { rowHeight, ascenders, descenders } = line.rowAttributes;
            const rowSize = rowHeight / scale / ROW_SHARE;
            const xHeight = (rowHeight - ascenders - descenders) / scale;
            const slope =
                (line.baseline.y1 - line.baseline.y0) /
                Math.max(1, line.baseline.x1 - line.baseline.x0);

            return columns(line, rowSize * scale).flatMap((words) => {
                const text = words
                    .map((word) => word.text)
                    .join(' ')
                    .trim();

                if (!LETTER.test(text)) {
                    return [];
                }

                const bounds = union(words.map((word) => word.bbox));
                const middle = (bounds.x0 + bounds.x1) / 2;
                const baseline =
                    (line.baseline.y0 + slope * (middle - line.baseline.x0)) /
                    scale;
                const wide = toBox(bounds, scale);
                const fitted = fit(text, wide.width, xHeight, rowSize, measure);
                const size = Math.round(fitted.size * 2) / 2;
                const { font } = fitted;
                const [rise, drop] = isRtl(text) ? [1, 0.45] : [0.8, 0.25];
                // Only as tall as letters of this size, so table lines stay out.
                const tight = {
                    ...bounds,
                    y0: Math.max(bounds.y0, (baseline - size * rise) * scale),
                    y1: Math.min(bounds.y1, (baseline + size * drop) * scale),
                };
                const box = toBox(tight, scale);
                const { paper, ink, inked } = colours(image, tight);

                return [
                    {
                        text,
                        box,
                        baseline,
                        size,
                        font,
                        bold: inked > BOLD_INK,
                        paper,
                        ink,
                        confidence: Math.round(
                            words.reduce(
                                (sum, word) => sum + word.confidence,
                                0,
                            ) / words.length,
                        ),
                    },
                ];
            });
        });

    return parts.map((part, i) => {
        const { box, size } = part;
        const rtl = isRtl(part.text);
        const others = parts
            .filter((_, j) => j !== i)
            .map((other) => other.box);
        const room = size * 0.1;
        // Clear a little around the words, but never into the next line.
        const above = Math.min(
            room,
            ...others
                .filter(
                    (o) =>
                        o.x < box.x + box.width &&
                        o.x + o.width > box.x &&
                        o.y + o.height <= box.y,
                )
                .map((o) => (box.y - o.y - o.height) / 2),
        );
        const below = Math.min(
            room,
            ...others
                .filter(
                    (o) =>
                        o.x < box.x + box.width &&
                        o.x + o.width > box.x &&
                        o.y >= box.y + box.height,
                )
                .map((o) => (o.y - box.y - box.height) / 2),
        );
        const side = Math.min(room, 2);

        return {
            id: `s${i}`,
            text: part.text,
            box,
            size,
            rtl,
            align: guessAlign(box, others, rtl),
            start: { x: box.x, y: part.baseline },
            end: { x: box.x + box.width, y: part.baseline },
            style: { font: part.font, bold: part.bold, italic: false },
            color: part.ink,
            confidence: part.confidence,
            scan: {
                words: box,
                clear: {
                    x: box.x - side,
                    y: box.y - Math.max(0, above),
                    width: box.width + side * 2,
                    height:
                        box.height + Math.max(0, above) + Math.max(0, below),
                },
                baseline: part.baseline,
                size,
                font: part.font,
                bold: part.bold,
                color: part.ink,
                paper: part.paper,
            },
        };
    });
}

/** A greyscale picture in the plain format Tesseract reads fastest. */
export function toGreyscale({ width, height, data }: Bitmap): Uint8Array {
    const header = new TextEncoder().encode(`P5\n${width} ${height}\n255\n`);
    const out = new Uint8Array(header.length + width * height);

    out.set(header);

    for (let i = 0, o = header.length; i < data.length; i += 4, o++) {
        out[o] = brightness(data, i);
    }

    return out;
}
