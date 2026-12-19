import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import {
    PDFArray,
    PDFDict,
    PDFDocument,
    PDFName,
    PDFRef,
    PDFStream,
} from 'pdf-lib';
import { beforeAll, describe, expect, it } from 'vitest';
import { PdfEditor } from './editor';
import type {
    Bitmap,
    CoverItem,
    Edits,
    Item,
    LineEdit,
    PageLine,
    ScanLine,
    TextItem,
} from './types';

const require = createRequire(import.meta.url);

const read = async (path: string | URL) => {
    const bytes = await readFile(path);

    return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length).slice();
};

const fixture = (name: string) =>
    read(new URL(`./fixtures/${name}.pdf`, import.meta.url));

let editor: PdfEditor;
let encoded = 0;
/** Stands in for the browser's JPEG encoder: any valid JPEG will do. */
let anyJpeg: Uint8Array<ArrayBuffer>;

beforeAll(async () => {
    const mixed = await fixture('mixed');
    const start = mixed.findIndex(
        (byte, i) =>
            byte === 0xff && mixed[i + 1] === 0xd8 && mixed[i + 2] === 0xff,
    );
    const end = mixed.findLastIndex(
        (byte, i) => byte === 0xff && mixed[i + 1] === 0xd9,
    );

    anyJpeg = mixed.slice(start, end + 2);
    editor = await PdfEditor.start(
        {
            pdfium: (
                await read(require.resolve('@embedpdf/pdfium/pdfium.wasm'))
            ).buffer,
            subset: (
                await read(
                    require.resolve('harfbuzzjs/dist/harfbuzz-subset.wasm'),
                )
            ).buffer,
        },
        (file) => read(new URL(`../../../fonts/${file}.ttf`, import.meta.url)),
        async () => {
            encoded++;

            return anyJpeg;
        },
    );
});

const texts = (lines: PageLine[]) => lines.map((line) => line.text);

const find = (lines: PageLine[], text: string): PageLine => {
    const line = lines.find((candidate) => candidate.text.includes(text));

    if (!line) {
        throw new Error(
            `No line with "${text}" in ${texts(lines).join(' | ')}`,
        );
    }

    return line;
};

/** Change one line, save, and reopen the result. */
async function change(
    name: string,
    page: number,
    text: string,
    edit: string,
    align?: LineEdit['align'],
) {
    const original = await fixture(name);

    editor.open(original);

    const before = editor.lines(page);
    const line = find(before, text);
    const edits: Edits = {
        lines: {
            [page]: {
                [line.id]: { text: edit, align: align ?? line.align },
            },
        },
        items: [],
    };
    const { outcomes } = await editor.render(page, 1, edits.lines[page], []);
    const saved = await editor.save(edits, {});

    editor.open(saved.bytes);

    return {
        original,
        before,
        line,
        saved,
        substituted: outcomes[line.id].substituted,
        box: outcomes[line.id].box,
        after: editor.lines(page),
    };
}

const withItems = async (name: string, items: Item[], assets = {}) => {
    editor.open(await fixture(name));

    const saved = await editor.save({ lines: {}, items }, assets);

    editor.open(saved.bytes);

    return saved;
};

const textItem = (overrides: Partial<TextItem>): TextItem => ({
    type: 'text',
    id: 't',
    page: 0,
    x: 100,
    y: 600,
    text: 'Paid',
    font: 'sans',
    size: 14,
    bold: false,
    italic: false,
    color: { r: 0, g: 0, b: 0 },
    ...overrides,
});

describe('reading lines', () => {
    it('joins letters into the lines and columns a person sees', async () => {
        editor.open(await fixture('invoice'));

        expect(texts(editor.lines(0))).toEqual([
            'Invoice 2026-118',
            'Dear customer, please find the amount due below. Payment is due on 14 March 2026 and should be',
            'made by bank transfer.',
            'Design work',
            'MVR 4,500.00',
            'Hosting',
            'MVR 950.00',
            'Total',
            'MVR 5,450.00',
            'ދިވެހިރާއްޖޭގެ ޖުމްހޫރިއްޔާ',
            'ޖުމުލަ އަގަކީ 4,500.00 ރުފިޔާ (MVR) އެވެ.',
            'Thank you for your business.',
        ]);
    });

    it('spots right-aligned amounts and Dhivehi', async () => {
        editor.open(await fixture('invoice'));

        const lines = editor.lines(0);

        expect(find(lines, '950.00').align).toBe('right');
        expect(find(lines, 'Dear').align).toBe('left');
        expect(find(lines, '(MVR) ').rtl).toBe(true);
    });

    it('places lines upright on turned and cropped pages', async () => {
        const { pages } = editor.open(await fixture('mixed'));
        const { box } = find(editor.lines(0), 'Sideways');

        expect(pages[0]).toEqual({ width: 540, height: 360 });
        // Turned a quarter, the words run down the page.
        expect(box.height).toBeGreaterThan(box.width);
        expect(box.x).toBeGreaterThan(460);
        expect(box.y).toBeGreaterThan(30);
        expect(box.y).toBeLessThan(50);
    });

    it('finds text inside forms and none in a scan', async () => {
        editor.open(await fixture('mixed'));

        expect(texts(editor.lines(1))).toEqual([
            'Inside a form',
            'Second line',
            'Outside',
        ]);
        expect(editor.lines(2)).toEqual([]);
    });
});

describe('changing lines', () => {
    it('uses the own font and leaves the other lines alone', async () => {
        const { before, after, line, saved, substituted } = await change(
            'invoice',
            0,
            'Dear customer',
            'Dear customer, please find the amount due below. Payment is due on 24 March 2026 and should be',
        );

        expect(substituted).toBeNull();
        expect(saved.changedPages).toEqual([]);
        expect(after[Number(line.id)].text).toContain('due on 24 March');
        expect(after[Number(line.id)].box.width).toBeCloseTo(line.box.width, 0);
        after.forEach((other, i) => {
            if (String(i) !== line.id) {
                expect(other).toEqual(before[i]);
            }
        });
    });

    it('keeps amounts lined up on the right as they grow', async () => {
        const { after, line, box } = await change(
            'invoice',
            0,
            'MVR 950.00',
            'MVR 10,950.00',
        );
        const grown = find(after, 'MVR 10,950.00');

        expect(grown.box.width).toBeGreaterThan(line.box.width + 5);
        expect(box?.x).toBeCloseTo(grown.box.x, 0);
        expect(grown.box.x + grown.box.width).toBeCloseTo(
            line.box.x + line.box.width,
            0,
        );
    });

    it('borrows letters the PDF left out, and adds only those', async () => {
        const { after, saved, original, substituted } = await change(
            'invoice',
            0,
            'Thank you',
            'Quick thanks, Zoe & Jazz!',
        );

        expect(substituted).toContain('Q');
        expect(saved.changedPages).toEqual([]);
        expect(texts(after)).toContain('Quick thanks, Zoe & Jazz!');
        expect(saved.bytes.length).toBeLessThan(original.length + 25_000);
    });

    it('deletes a line and its words from the file', async () => {
        const { after, before } = await change('invoice', 0, 'Design work', '');

        expect(texts(after)).not.toContain('Design work');
        expect(after).toHaveLength(before.length - 1);
    });

    it('leaves no loose vowel signs behind when Dhivehi is deleted', async () => {
        const { line } = await change('invoice', 0, '(MVR)', '');
        const { bitmap } = await editor.render(0, 1, {}, []);
        const ink = (box: PageLine['box']) => {
            let dark = 0;

            for (let y = box.y + 2; y < box.y + box.height - 2; y++) {
                for (let x = box.x; x < box.x + box.width; x++) {
                    const i =
                        (Math.round(y) * bitmap.width + Math.round(x)) * 4;

                    dark += bitmap.data[i] < 200 ? 1 : 0;
                }
            }

            return dark;
        };

        expect(ink(line.box)).toBe(0);
    });

    it('redraws Dhivehi from its right edge', async () => {
        const { after, line, saved, substituted } = await change(
            'invoice',
            0,
            '(MVR)',
            'ޖުމުލަ އަގަކީ 12,750.00 ރުފިޔާ (MVR) އެވެ.',
        );
        const changed = find(after, '12,750.00');

        expect(substituted).toBe('');
        expect(saved.changedPages).toEqual([]);
        expect(changed.text).toBe('ޖުމުލަ އަގަކީ 12,750.00 ރުފިޔާ (MVR) އެވެ.');
        expect(changed.box.x + changed.box.width).toBeCloseTo(
            line.box.x + line.box.width,
            -1,
        );
    });

    it('changes text inside a form without touching its neighbours', async () => {
        const { after, saved } = await change(
            'mixed',
            1,
            'Inside a form',
            'Inside the form',
        );

        expect(texts(after)).toEqual([
            'Inside the form',
            'Second line',
            'Outside',
        ]);
        expect(saved.changedPages).toEqual([]);
    });

    it('works on turned pages', async () => {
        const { after, line } = await change(
            'mixed',
            0,
            'Sideways',
            'Sideways words',
        );

        expect(texts(after)).toEqual(['Sideways words']);
        expect(after[0].box.x).toBeCloseTo(line.box.x, 0);
        expect(after[0].box.y).toBeCloseTo(line.box.y, 0);
    });
});

describe('adding things', () => {
    it('adds English and Dhivehi text as real text', async () => {
        const saved = await withItems('invoice', [
            textItem({ text: 'Paid in full\nMale’ office', y: 600 }),
            textItem({
                id: 'd',
                text: 'ފައިސާ ދެއްކިފައި: 14 މާރިޗު',
                x: 500,
                y: 680,
            }),
        ]);
        const lines = editor.lines(0);

        expect(saved.changedPages).toEqual([]);
        expect(texts(lines)).toEqual(
            expect.arrayContaining([
                'Paid in full',
                'Male’ office',
                'ފައިސާ ދެއްކިފައި: 14 މާރިޗު',
            ]),
        );
        expect(find(lines, 'Paid in full').box.x).toBeCloseTo(101, 0);

        const dhivehi = find(lines, 'މާރިޗު').box;

        expect(dhivehi.x + dhivehi.width).toBeCloseTo(499, -1);
    });

    it('keeps new text upright on a turned page', async () => {
        await withItems('mixed', [textItem({ text: 'Upright', y: 100 })]);

        const { box } = find(editor.lines(0), 'Upright');

        expect(box.width).toBeGreaterThan(box.height);
        expect(box.x).toBeCloseTo(101, 0);
        expect(box.y).toBeGreaterThan(98);
        expect(box.y).toBeLessThan(106);
    });

    it('removes what a cover hides', async () => {
        editor.open(await fixture('invoice'));

        const { box } = find(editor.lines(0), 'MVR 4,500.00');
        const saved = await withItems('invoice', [
            {
                type: 'cover',
                id: 'c',
                page: 0,
                color: { r: 255, g: 255, b: 255 },
                ...box,
            },
        ]);

        expect(saved.changedPages).toEqual([]);
        expect(texts(editor.lines(0))).not.toContain('MVR 4,500.00');
        expect(texts(editor.lines(0))).toContain('MVR 950.00');
    });

    it('keeps a scan a JPEG after covering part of it', async () => {
        encoded = 0;

        const saved = await withItems('mixed', [
            {
                type: 'cover',
                id: 'c',
                page: 2,
                color: { r: 238, g: 236, b: 230 },
                x: 60,
                y: 60,
                width: 200,
                height: 40,
            },
        ]);

        expect(encoded).toBe(1);
        expect(saved.bytes.length).toBeLessThan(60_000);
    });

    it('writes over words read off a scan as real text', async () => {
        editor.open(await fixture('mixed'));

        const scan: ScanLine = {
            words: { x: 60, y: 60, width: 160, height: 16 },
            clear: { x: 58, y: 57, width: 164, height: 22 },
            baseline: 73,
            size: 12,
            font: 'sans',
            bold: false,
            color: { r: 20, g: 30, b: 120 },
            paper: { r: 238, g: 236, b: 230 },
        };
        const edits: Edits = {
            lines: { 2: { s0: { text: 'Paid in full', align: 'left', scan } } },
            items: [],
        };

        expect(editor.scan(2)).not.toBeNull();

        const { outcomes } = await editor.render(2, 1, edits.lines[2], []);
        const saved = await editor.save(edits, {});

        expect(outcomes.s0.box?.x).toBeCloseTo(60, 0);
        expect(saved.changedPages).toEqual([]);
        editor.open(saved.bytes);
        expect(texts(editor.lines(2))).toEqual(['Paid in full']);
    });

    it('places pictures', async () => {
        const saved = await withItems(
            'invoice',
            [
                {
                    type: 'image',
                    id: 'i',
                    page: 0,
                    asset: 'photo',
                    x: 100,
                    y: 600,
                    width: 100,
                    height: 140,
                },
            ],
            { photo: anyJpeg },
        );
        const { bitmap } = await editor.render(0, 1, {}, []);
        const at = (x: number, y: number) =>
            bitmap.data[(y * bitmap.width + x) * 4];

        expect(saved.changedPages).toEqual([]);
        expect(at(105, 700)).toBeLessThan(250);
        expect(at(95, 700)).toBe(255);
    });

    it('returns the same pages when nothing changed', async () => {
        const saved = await withItems('invoice', []);

        expect(saved.changedPages).toEqual([]);
        expect(editor.lines(0)).toHaveLength(12);
    });
});

/** A picture or drawing used on two pages, with a cover over it on the first. */
describe('covering something other pages also use', () => {
    const cover: Item = {
        type: 'cover',
        id: 'c',
        page: 0,
        color: { r: 255, g: 0, b: 0 },
        x: 60,
        y: 60,
        width: 80,
        height: 40,
    };

    /** Two pages that both draw `name`, over a light blue background. */
    async function twoPages(
        add: (pdf: PDFDocument) => Promise<PDFRef> | PDFRef,
        content = 'q 0 0 0.5 rg 200 0 0 200 0 100 cm /It Do Q',
    ) {
        const pdf = await PDFDocument.create();
        const shared = await add(pdf);

        for (let i = 0; i < 2; i++) {
            const page = pdf.addPage([200, 300]);

            page.node.setXObject(PDFName.of('It'), shared);
            page.node.set(
                PDFName.of('Contents'),
                pdf.context.register(
                    pdf.context.flateStream(
                        `q 0.8 0.9 1 rg 0 0 200 300 re f Q ${content}`,
                    ),
                ),
            );
        }

        return new Uint8Array(await pdf.save());
    }

    const photo = async (pdf: PDFDocument) => (await pdf.embedJpg(anyJpeg)).ref;

    const look = async (page: number, covers: CoverItem[] = []) =>
        (await editor.render(page, 1, {}, covers)).bitmap;

    /** Pixels that differ outside the cover. */
    const changedAround = (a: Bitmap, b: Bitmap) => {
        let changed = 0;

        for (let y = 0; y < a.height; y++) {
            for (let x = 0; x < a.width; x++) {
                const i = (y * a.width + x) * 4;
                const covered = x >= 57 && x <= 143 && y >= 57 && y <= 103;

                if (
                    !covered &&
                    [0, 1, 2].some(
                        (c) => Math.abs(a.data[i + c] - b.data[i + c]) > 12,
                    )
                ) {
                    changed++;
                }
            }
        }

        return changed;
    };

    /** Objects in a saved PDF that nothing points to. */
    async function leftovers(bytes: Uint8Array) {
        const { context } = await PDFDocument.load(bytes);
        const reached = new Set<string>();
        const waiting: unknown[] = [
            context.trailerInfo.Root,
            context.trailerInfo.Info,
        ];

        while (waiting.length) {
            const next = waiting.pop();

            if (next instanceof PDFRef) {
                if (!reached.has(next.tag)) {
                    reached.add(next.tag);
                    waiting.push(context.lookup(next));
                }
            } else if (next instanceof PDFStream) {
                waiting.push(next.dict);
            } else if (next instanceof PDFDict) {
                waiting.push(...next.values());
            } else if (next instanceof PDFArray) {
                waiting.push(...next.asArray());
            }
        }

        return context
            .enumerateIndirectObjects()
            .filter(([ref]) => !reached.has(ref.tag));
    }

    it('leaves the other pages alone', async () => {
        editor.open(await twoPages(photo));

        const before = await look(1);
        const saved = await editor.save({ lines: {}, items: [cover] }, {});

        editor.open(saved.bytes);

        expect(saved.changedPages).toEqual([]);
        expect((await look(1)).data).toEqual(before.data);
    });

    it('leaves no mark when the cover is taken away again', async () => {
        editor.open(await twoPages(photo));

        const before = [await look(0), await look(1)];

        await look(0, [cover as CoverItem]);

        expect((await look(0)).data).toEqual(before[0].data);
        expect((await look(1)).data).toEqual(before[1].data);
    });

    it('removes the old words from the file for good', async () => {
        editor.open(await fixture('mixed'));

        const line = find(editor.lines(1), 'Inside a form');
        const { bytes } = await editor.save(
            {
                lines: { 1: { [line.id]: { text: 'New', align: 'left' } } },
                items: [],
            },
            {},
        );

        expect(await leftovers(bytes)).toEqual([]);
    });

    it('keeps the see-through parts of a one-colour picture', async () => {
        // Stripes: ink on every other group of eight pixels.
        const stencil = (pdf: PDFDocument) =>
            pdf.context.register(
                pdf.context.flateStream(
                    Uint8Array.from({ length: 25 * 200 }, (_, i) =>
                        (i % 25) % 2 ? 255 : 0,
                    ),
                    {
                        Type: 'XObject',
                        Subtype: 'Image',
                        Width: 200,
                        Height: 200,
                        ImageMask: true,
                        BitsPerComponent: 1,
                    },
                ),
            );

        editor.open(await twoPages(stencil));

        const before = await look(0);

        expect(changedAround(before, await look(0, [cover as CoverItem]))).toBe(
            0,
        );

        const saved = await editor.save({ lines: {}, items: [cover] }, {});

        editor.open(saved.bytes);
        expect(changedAround(before, await look(0))).toBe(0);
    });

    it('keeps the see-through parts of a photo', async () => {
        const faded = async (pdf: PDFDocument) => {
            const image = await pdf.embedJpg(anyJpeg);

            await pdf.flush();

            const mask = pdf.context.register(
                pdf.context.flateStream(
                    Uint8Array.from({ length: 64 * 64 }, (_, i) =>
                        i < 64 * 32 ? 255 : 0,
                    ),
                    {
                        Type: 'XObject',
                        Subtype: 'Image',
                        Width: 64,
                        Height: 64,
                        ColorSpace: 'DeviceGray',
                        BitsPerComponent: 8,
                    },
                ),
            );

            pdf.context
                .lookup(image.ref, PDFStream)
                .dict.set(PDFName.of('SMask'), mask);

            return image.ref;
        };

        encoded = 0;
        editor.open(await twoPages(faded));

        const before = await look(0);
        const saved = await editor.save({ lines: {}, items: [cover] }, {});

        editor.open(saved.bytes);

        expect(encoded).toBe(0);
        expect(changedAround(before, await look(0))).toBe(0);
    });
});

describe('missing letters', () => {
    it('names the ones that cannot be drawn', async () => {
        expect(await editor.missing('Hello ދިވެހި')).toEqual([]);
        expect(await editor.missing('Hi 你')).toEqual(['你']);
    });
});
