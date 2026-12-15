import bidiFactory from 'bidi-js';
import * as hb from 'harfbuzzjs';
import { fontFile } from './fonts';
import type { FontFamily, FontFile, FontStyle } from './fonts';
import { lineHeight } from './row-height';

/** A glyph to draw, in ems from the start of its line. */
export type Glyph = {
    file: FontFile;
    id: number;
    x: number;
    y: number;
    /** The font's own advance, for drawing neighbours in one go. */
    advance: number;
    /** The letters it stands for. */
    text: string;
};

export type ShapedLine = { glyphs: Glyph[]; width: number };

export type LoadFont = (file: FontFile) => Promise<Uint8Array<ArrayBuffer>>;

type Face = {
    bytes: Uint8Array<ArrayBuffer>;
    font: hb.Font;
    unitsPerEm: number;
    letters: Set<number>;
};

/** Fonts to try for a text, best first. The page's CSS uses the same order. */
export function fontOrder(
    family: FontFamily,
    style: FontStyle,
    rtl: boolean,
): FontFile[] {
    const own = fontFile(family, style, false);
    const dhivehi = fontFile(family, style, true);

    return rtl ? [dhivehi, own] : [own, dhivehi];
}

const bidi = bidiFactory();

/** Runs of one direction, in the order they appear on the page. */
function visualRuns(text: string, rtl: boolean) {
    const { levels } = bidi.getEmbeddingLevels(text, rtl ? 'rtl' : 'ltr');
    const runs: { start: number; end: number; level: number }[] = [];

    for (let i = 0; i < text.length; i++) {
        const last = runs.at(-1);

        if (last && last.level === levels[i]) {
            last.end = i + 1;
        } else {
            runs.push({ start: i, end: i + 1, level: levels[i] });
        }
    }

    const highest = Math.max(0, ...runs.map((run) => run.level));

    // The standard's rule L2: flip runs from the deepest level outwards.
    for (let level = highest; level > 0; level--) {
        for (let i = 0; i < runs.length; i++) {
            let end = i;

            while (end < runs.length && runs[end].level >= level) {
                end++;
            }

            if (end > i) {
                runs.splice(i, end - i, ...runs.slice(i, end).reverse());
                i = end;
            }
        }
    }

    return runs;
}

/** Picks glyphs and positions for new text, with HarfBuzz. */
export class Shaper {
    private faces = new Map<FontFile, Face>();
    private readonly load: LoadFont;

    constructor(load: LoadFont) {
        this.load = load;
    }

    /** Load the fonts a later `shape` needs. */
    async prepare(files: FontFile[]): Promise<void> {
        for (const file of files) {
            if (this.faces.has(file)) {
                continue;
            }

            const bytes = await this.load(file);
            const face = new hb.Face(new hb.Blob(bytes.slice().buffer));

            this.faces.set(file, {
                bytes,
                font: new hb.Font(face),
                unitsPerEm: face.upem,
                letters: new Set(face.collectUnicodes()),
            });
        }
    }

    private face(file: FontFile): Face {
        const face = this.faces.get(file);

        if (!face) {
            throw new Error(`Font ${file} isn't loaded.`);
        }

        return face;
    }

    bytes = (file: FontFile) => this.face(file).bytes;

    has = (file: FontFile, letter: string) =>
        this.face(file).letters.has(letter.codePointAt(0) ?? 0);

    /** Where the first baseline sits below the top of a text, in ems. */
    baseline(file: FontFile, rtl: boolean): number {
        const { font, unitsPerEm } = this.face(file);
        const { ascender, descender } = font.hExtents();
        const height = (ascender - descender) / unitsPerEm;

        return (lineHeight(rtl) - height) / 2 + ascender / unitsPerEm;
    }

    shape(
        text: string,
        files: FontFile[],
        rtl: boolean,
        kerning = true,
    ): ShapedLine {
        const glyphs: Glyph[] = [];
        let x = 0;

        for (const run of visualRuns(text, rtl)) {
            const backwards = run.level % 2 === 1;
            const parts = this.splitByFont(
                text.slice(run.start, run.end),
                files,
            );

            for (const part of backwards ? parts.reverse() : parts) {
                const { font, unitsPerEm } = this.face(part.file);
                const buffer = new hb.Buffer();

                buffer.addText(part.text);
                buffer.guessSegmentProperties();
                buffer.setDirection(
                    backwards ? hb.Direction.RTL : hb.Direction.LTR,
                );
                hb.shape(font, buffer, [
                    new hb.Feature('liga', 0),
                    new hb.Feature('clig', 0),
                    new hb.Feature('kern', kerning ? 1 : 0),
                ]);

                const positions = buffer.getGlyphPositions();

                buffer.getGlyphInfos().forEach((info, i) => {
                    const at = positions[i];

                    glyphs.push({
                        file: part.file,
                        id: info.codepoint,
                        x: x + at.xOffset / unitsPerEm,
                        y: at.yOffset / unitsPerEm,
                        advance:
                            font.glyphHAdvance(info.codepoint) / unitsPerEm,
                        text: String.fromCodePoint(
                            part.text.codePointAt(info.cluster) ?? 32,
                        ),
                    });
                    x += at.xAdvance / unitsPerEm;
                });
            }
        }

        return { glyphs, width: x };
    }

    /** Letters no font here can draw. */
    missing(text: string, files: FontFile[]): string[] {
        return [...new Set(text)].filter(
            (letter) =>
                letter.trim() && !files.some((file) => this.has(file, letter)),
        );
    }

    private splitByFont(text: string, files: FontFile[]) {
        const parts: { text: string; file: FontFile }[] = [];

        for (const letter of text) {
            const last = parts.at(-1);
            const file =
                files.find((candidate) => this.has(candidate, letter)) ??
                last?.file ??
                files[0];

            if (last && last.file === file) {
                last.text += letter;
            } else {
                parts.push({ text: letter, file });
            }
        }

        return parts;
    }
}
