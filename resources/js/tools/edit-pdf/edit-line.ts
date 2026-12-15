import { isRtl } from './direction';
import type { FontBook } from './font-book';
import { fontFile } from './fonts';
import type { FontFile } from './fonts';
import { lineCells, unchanged } from './lines';
import type { LineGroup, Piece } from './lines';
import { compose } from './matrix';
import type { Matrix } from './matrix';
import type { Pdfium } from './pdfium';
import type { ReadPage, TextObject } from './read-page';
import { fontOrder } from './shape';
import type { Shaper, ShapedLine } from './shape';
import type { Color, LineEdit } from './types';

export type Target = {
    pdfium: Pdfium;
    document: number;
    page: number;
    fonts: FontBook;
    shaper: Shaper;
};

export type EditedLine = {
    /** Letters the line's font didn't have, '' when Dhivehi was redrawn. */
    substituted: string | null;
    /** Objects to add once text inside forms has been cleared. */
    afterRedaction: number[];
    /** Where the line now starts and ends; null once deleted. */
    extent: { start: number; end: number } | null;
};

type Entry = { letter: string; u: number; style: TextObject; file?: FontFile };

/** A letter no font has, used to see what "missing" looks like in a font. */
const NEVER_PRESENT = '\ue5a3';

/**
 * Make objects for a shaped line. `base` takes points along the text (y up)
 * to the page.
 */
export function drawShaped(
    { pdfium, document, fonts }: Target,
    line: ShapedLine,
    text: string,
    size: number,
    base: Matrix,
    color: Color,
    alpha = 255,
): number[] {
    const objects: number[] = [];

    for (let i = 0; i < line.glyphs.length; i++) {
        const first = line.glyphs[i];
        const ids = [first.id];
        let end = first.x + first.advance;

        while (i + 1 < line.glyphs.length) {
            const next = line.glyphs[i + 1];

            if (
                next.file !== first.file ||
                next.y !== first.y ||
                Math.abs(next.x - end) > 0.002
            ) {
                break;
            }

            ids.push(next.id);
            end = next.x + next.advance;
            i++;
        }

        ids.forEach((id) => fonts.note(first.file, id, text));

        const object = pdfium.newGlyphs(
            document,
            fonts.handle(first.file),
            size,
            ids,
        );

        pdfium.setMatrix(
            object,
            compose([1, 0, 0, 1, first.x * size, first.y * size], base),
        );
        pdfium.setFillColor(object, color, alpha);
        objects.push(object);
    }

    return objects;
}

/** A point on a line, as a transform from upright text to the page. */
function lineMatrix(angle: number, u: number, v: number): Matrix {
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);

    return [cos, sin, -sin, cos, u * cos - v * sin, u * sin + v * cos];
}

const median = (values: number[]) =>
    [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

/** Fonts an edited line may need. */
export function fontsForEdit(
    group: LineGroup,
    page: ReadPage,
    edit: LineEdit,
): FontFile[] {
    const styles = group.pieces.flatMap(
        (piece) => page.objects.get(piece.key)?.match ?? [],
    );
    const rtl = group.rtl || isRtl(edit.text);

    return styles.flatMap((style) => fontOrder(style.family, style, rtl));
}

/**
 * Change a line's words. Text before the change stays untouched, text after
 * it moves along, and new letters use the line's own font when it has them.
 */
export function editLine(
    target: Target,
    read: ReadPage,
    group: LineGroup,
    edit: LineEdit,
): EditedLine {
    const { pdfium, document, page, shaper } = target;
    const { api } = pdfium;
    const styleOf = (piece: Piece) => {
        const object = read.objects.get(piece.key);

        if (!object) {
            throw new Error('Text object not found.');
        }

        return object;
    };
    const nested = group.pieces.some((piece) => styleOf(piece).nested);
    const text = edit.text.trimEnd();

    const indexOf = (handle: number) => {
        const count = api.FPDFPage_CountObjects(page);

        for (let i = 0; i < count; i++) {
            if (api.FPDFPage_GetObject(page, i) === handle) {
                return i;
            }
        }

        return count;
    };

    /** Swap the pieces for new objects, kept at the same depth on the page. */
    const replace = (removed: Piece[], added: number[], near: Piece) => {
        if (nested) {
            return added;
        }

        let index = indexOf((removed[0] ?? near).key) + 1;

        for (const object of added) {
            api.FPDFPage_InsertObjectAtIndex(page, object, index++);
        }

        for (const piece of removed) {
            for (const handle of [piece.key, ...styleOf(piece).copies]) {
                api.FPDFPage_RemoveObject(page, handle);
                api.FPDFPageObj_Destroy(handle);
            }
        }

        return [];
    };

    const everything = [...group.pieces, ...group.copies];
    const first = group.pieces[0];

    if (!text) {
        return {
            substituted: null,
            afterRedaction: replace(everything, [], first),
            extent: null,
        };
    }

    const cells = lineCells(group.pieces);
    const lastCell = cells[cells.length - 1];
    const lineStart = cells[0].u;
    const lineEnd = lastCell.piece
        ? Math.max(
              group.end,
              lastCell.u +
                  pdfium.letterWidth(
                      styleOf(lastCell.piece).font,
                      lastCell.char,
                  ) *
                      styleOf(lastCell.piece).em,
          )
        : group.end;

    /** Redraw the whole line in one of our fonts. */
    const redraw = (rtl: boolean, substituted: string): EditedLine => {
        const style = styleOf(first);
        const files = fontOrder(style.match.family, style.match, rtl);
        const shaped = shaper.shape(text, files, rtl, rtl);
        const width = shaped.width * group.size;
        const u =
            edit.align === 'right'
                ? lineEnd - width
                : edit.align === 'center'
                  ? (lineStart + lineEnd - width) / 2
                  : lineStart;

        const afterRedaction = replace(
            everything,
            drawShaped(
                target,
                shaped,
                text,
                group.size,
                lineMatrix(group.angle, u, group.v),
                style.color,
                style.alpha,
            ),
            first,
        );

        return {
            substituted,
            afterRedaction,
            extent: { start: u, end: u + width },
        };
    };

    if (group.rtl || isRtl(text)) {
        return redraw(true, '');
    }

    const before = cells.map((cell) => cell.char);

    while (before.length && !before[before.length - 1].trim()) {
        before.pop();
    }

    const after = Array.from(text);
    const { prefix, suffix } = unchanged(before, after);
    const changeEnd = before.length - suffix;
    const inserted = after.slice(prefix, after.length - suffix);
    const stylePiece =
        cells.slice(prefix, changeEnd).find((cell) => cell.piece)?.piece ??
        cells
            .slice(0, prefix)
            .reverse()
            .find((cell) => cell.piece)?.piece ??
        first;
    const style = styleOf(stylePiece);
    const touched = new Set(
        group.pieces.filter((piece) => {
            const start = cells.findIndex((cell) => cell.piece === piece);
            const end = start + piece.chars.length;

            return nested || (start < changeEnd && end > prefix);
        }),
    );

    const blanks = new Map<number, string>();
    const canDraw = (object: TextObject, letter: string) => {
        if (!letter.trim()) {
            return true;
        }

        if (read.seen.get(object.font)?.has(letter)) {
            return true;
        }

        let blank = blanks.get(object.font);

        if (blank === undefined) {
            blank = pdfium.outline(object.font, NEVER_PRESENT);
            blanks.set(object.font, blank);
        }

        const outline = pdfium.outline(object.font, letter);

        return outline !== '' && outline !== blank;
    };

    const missing = [...new Set(inserted)].filter(
        (letter) => !canDraw(style, letter),
    );
    const broken = cells.some(
        (cell) =>
            cell.piece && touched.has(cell.piece) && cell.char === '\ufffd',
    );

    // Mixing two different-looking fonts in a line reads worse than one.
    if (broken || (missing.length && !style.match.sameWidths)) {
        return redraw(false, missing.join(''));
    }

    const twin = fontFile(style.match.family, style.match, false);

    // Letters here may be spread out or squeezed, so new ones follow suit.
    const steps = cells.flatMap((cell, i) => {
        const next = cells[i + 1];

        return next && cell.piece && styleOf(cell.piece).font === style.font
            ? [{ letter: cell.char, step: next.u - cell.u }]
            : [];
    });
    const extra = steps
        .filter(({ letter }) => letter.trim())
        .map(
            ({ letter, step }) =>
                step - pdfium.letterWidth(style.font, letter) * style.em,
        );
    const tracking = extra.length ? median(extra) : 0;
    const spaces = steps.filter(({ letter }) => !letter.trim());
    const spaceWidth = spaces.length
        ? median(spaces.map(({ step }) => step))
        : (pdfium.letterWidth(style.font, ' ') || 0.25) * style.em;
    const advance = (letter: string) => {
        if (!letter.trim()) {
            return spaceWidth;
        }

        const width = missing.includes(letter)
            ? shaper.shape(letter, [twin], false).width
            : pdfium.letterWidth(style.font, letter);

        return (
            width * style.em +
            (Math.abs(tracking) > style.em * 0.01 ? tracking : 0)
        );
    };

    let u = cells[prefix]?.u ?? lineEnd;

    if (prefix >= before.length) {
        u = cells[before.length]?.u ?? lineEnd;
    }

    const added: Entry[] = inserted.map((letter) => {
        const entry: Entry = {
            letter,
            u,
            style,
            file: missing.includes(letter) ? twin : undefined,
        };

        u += advance(letter);

        return entry;
    });
    const oldEnd = changeEnd < cells.length ? cells[changeEnd].u : lineEnd;
    const growth = u - oldEnd;
    const shift =
        edit.align === 'right'
            ? -growth
            : edit.align === 'center'
              ? -growth / 2
              : 0;
    const keep = (from: number, to: number, by: number): Entry[] =>
        cells.slice(from, to).flatMap((cell) =>
            cell.piece && touched.has(cell.piece)
                ? [
                      {
                          letter: cell.char,
                          u: cell.u + by,
                          style: styleOf(cell.piece),
                      },
                  ]
                : [],
        );
    const entries = [
        ...keep(0, prefix, shift),
        ...added.map((entry) => ({ ...entry, u: entry.u + shift })),
        ...keep(changeEnd, cells.length, shift + growth),
    ];
    const objects: number[] = [];

    for (let i = 0; i < entries.length; i++) {
        const start = entries[i];
        let run = start.letter;
        let end =
            start.u +
            pdfium.letterWidth(start.style.font, start.letter) * start.style.em;

        if (!start.letter.trim()) {
            continue;
        }

        while (!start.file && i + 1 < entries.length) {
            const next = entries[i + 1];

            if (
                next.file ||
                next.style.font !== start.style.font ||
                next.style.em !== start.style.em ||
                Math.abs(next.u - end) > start.style.em * 0.012 ||
                (!next.letter.trim() &&
                    !read.seen.get(start.style.font)?.has(next.letter))
            ) {
                break;
            }

            run += next.letter;
            end +=
                pdfium.letterWidth(next.style.font, next.letter) *
                next.style.em;
            i++;
        }

        if (start.file) {
            objects.push(
                ...drawShaped(
                    target,
                    shaper.shape(run, [start.file], false),
                    run,
                    start.style.em,
                    lineMatrix(group.angle, start.u, group.v),
                    start.style.color,
                    start.style.alpha,
                ),
            );
            continue;
        }

        const object = pdfium.newText(
            document,
            start.style.font,
            start.style.fontSize,
            run,
        );
        const [a, b, c, d] = start.style.matrix;
        const [, , , , x, y] = lineMatrix(group.angle, start.u, group.v);

        pdfium.setMatrix(object, [a, b, c, d, x, y]);
        pdfium.setFillColor(object, start.style.color, start.style.alpha);
        objects.push(object);
    }

    // Move what's left of the line before handles are removed.
    const moved = group.pieces.filter((piece) => !touched.has(piece));

    for (const piece of moved) {
        const start = cells.findIndex((cell) => cell.piece === piece);
        const by = shift + (start >= changeEnd ? growth : 0);

        if (Math.abs(by) < 0.001) {
            continue;
        }

        const dx = by * Math.cos(group.angle);
        const dy = by * Math.sin(group.angle);

        for (const handle of [piece.key, ...styleOf(piece).copies]) {
            api.FPDFPageObj_Transform(handle, 1, 0, 0, 1, dx, dy);
            api.FPDFPageObj_TransformClipPath(handle, 1, 0, 0, 1, dx, dy);
        }
    }

    return {
        substituted: missing.length ? missing.join('') : null,
        afterRedaction: replace(
            [...touched, ...group.copies],
            objects,
            stylePiece,
        ),
        extent: {
            start: group.start + shift,
            end: lineEnd + growth + shift,
        },
    };
}
