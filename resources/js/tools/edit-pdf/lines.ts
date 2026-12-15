import { isRtl, readingOrder } from './direction';
import type { Align, Box } from './types';

/** One letter on the page, measured along its line (u) and across it (v). */
export type Char = {
    char: string;
    /** Pen position and the glyph's own edges along the line. */
    u: number;
    start: number;
    end: number;
};

/** A run of text the PDF draws in one go: a line, a word or one letter. */
export type Piece = {
    /** Tells the piece apart from the page's other pieces. */
    key: number;
    chars: Char[];
    /** Distance of the baseline across the page. */
    v: number;
    /** The line's slope in radians. */
    angle: number;
    size: number;
    font: number;
};

export type LineGroup = {
    pieces: Piece[];
    /** The same text drawn again on top, e.g. for fake bold. */
    copies: Piece[];
    text: string;
    rtl: boolean;
    size: number;
    start: number;
    end: number;
    v: number;
    angle: number;
};

const startOf = (piece: Piece) =>
    Math.min(...piece.chars.map((char) => char.start));
const endOf = (piece: Piece) =>
    Math.max(...piece.chars.map((char) => char.end));
const textOf = (piece: Piece) => piece.chars.map(({ char }) => char).join('');

/** A wider gap than this starts a new line, e.g. the next table column. */
const COLUMN_GAP = 1.2;
const WORD_GAP = 0.16;

/** Whether two pieces next to each other need a space between them. */
const needsSpace = (left: Piece, right: Piece) =>
    !/\s$/.test(textOf(left)) &&
    !/^\s/.test(textOf(right)) &&
    startOf(right) - endOf(left) > WORD_GAP * left.size;

/** Join the page's pieces into the lines a person sees. */
export function groupLines(pieces: Piece[]): LineGroup[] {
    const isBlank = (piece: Piece) => !textOf(piece).trim();
    const rows: Piece[][] = [];
    // Words first, so spaces drawn on their own join a line but never start one.
    const ordered = pieces
        .filter((piece) => piece.chars.length)
        .sort((a, b) => Number(isBlank(a)) - Number(isBlank(b)));

    for (const piece of ordered) {
        const row = rows.find(([first]) => {
            const size = Math.max(first.size, piece.size);

            return (
                Math.abs(first.angle - piece.angle) < 0.01 &&
                Math.abs(first.v - piece.v) < size * 0.12 &&
                size / Math.min(first.size, piece.size) < 1.3
            );
        });

        if (row) {
            row.push(piece);
        } else if (!isBlank(piece)) {
            rows.push([piece]);
        }
    }

    return rows.flatMap((row) => {
        const groups: { pieces: Piece[]; copies: Piece[]; end: number }[] = [];

        row.sort((a, b) => startOf(a) - startOf(b));

        for (const piece of row) {
            const group = groups.at(-1);
            const start = startOf(piece);

            if (isBlank(piece)) {
                if (group && start - group.end < piece.size * COLUMN_GAP) {
                    group.pieces.push(piece);
                }

                continue;
            }

            if (!group || start - group.end > piece.size * COLUMN_GAP) {
                groups.push({
                    pieces: [piece],
                    copies: [],
                    end: endOf(piece),
                });
                continue;
            }

            const twin = group.pieces.find(
                (other) =>
                    Math.abs(startOf(other) - start) < piece.size * 0.1 &&
                    textOf(other) === textOf(piece),
            );

            (twin ? group.copies : group.pieces).push(piece);
            group.end = Math.max(group.end, endOf(piece));
        }

        return groups.map((group) => describe(group.pieces, group.copies));
    });
}

function describe(pieces: Piece[], copies: Piece[]): LineGroup {
    const rtl = isRtl(pieces.map(textOf).join(''));
    const size = Math.max(...pieces.map((piece) => piece.size));
    const text = rtl
        ? readingOrder(
              pieces.flatMap((piece) =>
                  piece.chars.map((char) => ({ ...char, origin: char.u })),
              ),
              size,
          )
        : lineCells(pieces)
              .map((cell) => cell.char)
              .join('');

    return {
        pieces,
        copies,
        text: text.replace(/\s+$/, ''),
        rtl,
        size,
        start: Math.min(...pieces.map(startOf)),
        end: Math.max(...pieces.map(endOf)),
        v: pieces[0].v,
        angle: pieces[0].angle,
    };
}

/** A letter's place in a line; `piece` is null for a space only seen as a gap. */
export type Cell = {
    char: string;
    u: number;
    piece: Piece | null;
};

/** The letters of a left-to-right line, with a space wherever words part. */
export function lineCells(pieces: Piece[]): Cell[] {
    return pieces.flatMap((piece, i) => {
        const cells: Cell[] = piece.chars.map(({ char, u }) => ({
            char,
            u,
            piece,
        }));
        const previous = pieces[i - 1];

        return previous && needsSpace(previous, piece)
            ? [{ char: ' ', u: endOf(previous), piece: null }, ...cells]
            : cells;
    });
}

/** How much of the start and end of a line an edit left alone. */
export function unchanged(
    before: ArrayLike<string>,
    after: ArrayLike<string>,
): { prefix: number; suffix: number } {
    const shortest = Math.min(before.length, after.length);
    let prefix = 0;
    let suffix = 0;

    while (prefix < shortest && before[prefix] === after[prefix]) {
        prefix++;
    }

    while (
        suffix < shortest - prefix &&
        before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
    ) {
        suffix++;
    }

    return { prefix, suffix };
}

/** Guess how a line is aligned from the edges it shares with the others. */
export function guessAlign(box: Box, others: Box[], rtl: boolean): Align {
    const edges = (b: Box) => ({
        left: b.x,
        center: b.x + b.width / 2,
        right: b.x + b.width,
    });
    const own = edges(box);
    const shared = (edge: Align) =>
        others.filter((other) => Math.abs(edges(other)[edge] - own[edge]) < 1)
            .length;
    const natural: Align = rtl ? 'right' : 'left';
    const order: Align[] = rtl
        ? ['right', 'center', 'left']
        : ['left', 'right', 'center'];

    return order.reduce(
        (best, edge) => (shared(edge) > shared(best) ? edge : best),
        natural,
    );
}
