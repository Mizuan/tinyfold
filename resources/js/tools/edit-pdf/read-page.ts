import type { FontMatch } from './fonts';
import { matchFont } from './fonts';
import { groupLines } from './lines';
import type { LineGroup, Piece } from './lines';
import type { Matrix } from './matrix';
import { OBJECT_TEXT } from './pdfium';
import type { Pdfium } from './pdfium';
import type { Color } from './types';

const INVISIBLE_MODES = [3, 7];
const PDFIUM_HYPHEN = 2;
const UNKNOWN = '\ufffd';

/** What PDFium needs to redraw or move a piece of text. */
export type TextObject = {
    handle: number;
    /** Inside a form (a reusable block), so it can't be moved on its own. */
    nested: boolean;
    font: number;
    fontSize: number;
    /** The matrix its letters are drawn with, forms included. */
    matrix: Matrix;
    /** Width of an em along the line. */
    em: number;
    color: Color;
    alpha: number;
    match: FontMatch;
    /** Drawn with it but without letters of their own, e.g. loose vowel signs. */
    copies: number[];
};

export type ReadPage = {
    groups: LineGroup[];
    /** By piece key. */
    objects: Map<number, TextObject>;
    /** Letters each font has drawn on this page. */
    seen: Map<number, Set<string>>;
};

const isUpright = (angle: number) => Math.abs(Math.sin(2 * angle)) < 0.01;

/** Find the lines of text on a page that can be edited. */
export function readPage(pdfium: Pdfium, page: number): ReadPage {
    const { api } = pdfium;
    const textPage = api.FPDFText_LoadPage(page);
    const objects = new Map<number, TextObject>();
    const pieces = new Map<number, Piece>();
    const skipped = new Set<number>();
    const seen = new Map<number, Set<string>>();
    const topLevel = new Set<number>();

    for (let i = 0; i < api.FPDFPage_CountObjects(page); i++) {
        const object = api.FPDFPage_GetObject(page, i);

        if (api.FPDFPageObj_GetType(object) === OBJECT_TEXT) {
            topLevel.add(object);
        }
    }

    const count = api.FPDFText_CountChars(textPage);

    for (let i = 0; i < count; i++) {
        const handle = api.FPDFText_GetTextObject(textPage, i);
        const code = api.FPDFText_GetUnicode(textPage, i);

        if (
            !handle ||
            skipped.has(handle) ||
            (code < 32 && code !== PDFIUM_HYPHEN && code !== 0) ||
            api.FPDFText_IsGenerated(textPage, i) === 1
        ) {
            continue;
        }

        let object = objects.get(handle);
        let piece = pieces.get(handle);

        if (!object || !piece) {
            const matrix = pdfium.charMatrix(textPage, i);
            const fontSize = pdfium.fontSize(handle);
            const mode = api.FPDFTextObj_GetTextRenderMode(handle);

            if (
                !matrix ||
                !fontSize ||
                INVISIBLE_MODES.includes(mode) ||
                matrix[0] * matrix[3] - matrix[1] * matrix[2] <= 0
            ) {
                skipped.add(handle);
                continue;
            }

            const font = api.FPDFTextObj_GetFont(handle);
            const fill = pdfium.fillColor(handle);

            object = {
                handle,
                nested: !topLevel.has(handle),
                font,
                fontSize,
                matrix,
                em: Math.hypot(matrix[0], matrix[1]) * fontSize,
                color: fill ?? { r: 0, g: 0, b: 0 },
                alpha: fill?.alpha ?? 255,
                match: matchFont(
                    pdfium.fontName(font),
                    api.FPDFFont_GetFlags(font),
                    api.FPDFFont_GetWeight(font),
                ),
                copies: [],
            };
            piece = {
                key: handle,
                chars: [],
                v: 0,
                angle: Math.atan2(matrix[1], matrix[0]),
                size: Math.hypot(matrix[2], matrix[3]) * fontSize,
                font,
            };
            objects.set(handle, object);
            pieces.set(handle, piece);
        }

        const origin = pdfium.charOrigin(textPage, i);

        if (!origin) {
            continue;
        }

        const known =
            code !== 0 && api.FPDFText_HasUnicodeMapError(textPage, i) !== 1;
        const char = !known
            ? UNKNOWN
            : code === PDFIUM_HYPHEN
              ? '-'
              : String.fromCodePoint(code);
        const cos = Math.cos(piece.angle);
        const sin = Math.sin(piece.angle);
        const u = origin.x * cos + origin.y * sin;
        const box = pdfium.charBox(textPage, i);
        const edges =
            box && char.trim()
                ? [
                      [box[0], box[2]],
                      [box[0], box[3]],
                      [box[1], box[2]],
                      [box[1], box[3]],
                  ].map(([x, y]) => x * cos + y * sin)
                : [u];

        if (!piece.chars.length) {
            piece.v = origin.y * cos - origin.x * sin;
        }

        piece.chars.push({
            char,
            u,
            start: Math.min(...edges),
            end: Math.max(...edges),
        });

        if (known) {
            const letters = seen.get(object.font) ?? new Set<string>();

            letters.add(char);
            seen.set(object.font, letters);
        }
    }

    api.FPDFText_ClosePage(textPage);

    // Some text has no letters of its own: vowel signs drawn apart from their
    // letter, or words drawn twice to look bold. Keep it with what it sits on.
    const anchors = [...objects.values()].flatMap((object) => {
        const edges = object.nested ? null : pdfium.bounds(object.handle);

        return edges ? [{ object, edges }] : [];
    });

    for (const handle of topLevel) {
        const own =
            objects.has(handle) || skipped.has(handle)
                ? null
                : pdfium.bounds(handle);

        if (!own) {
            continue;
        }

        const x = (own[0] + own[2]) / 2;
        const y = (own[1] + own[3]) / 2;
        const closest = anchors
            .map(({ object, edges }) => ({
                object,
                distance: Math.hypot(
                    Math.max(edges[0] - x, 0, x - edges[2]),
                    Math.max(edges[1] - y, 0, y - edges[3]),
                ),
            }))
            .sort((a, b) => a.distance - b.distance)[0];

        if (closest && closest.distance < closest.object.em * 0.6) {
            closest.object.copies.push(handle);
        }
    }

    const groups = groupLines([...pieces.values()]).filter(
        (group) =>
            isUpright(group.angle) ||
            group.pieces.every((piece) => !objects.get(piece.key)?.nested),
    );

    return { groups, objects, seen };
}
