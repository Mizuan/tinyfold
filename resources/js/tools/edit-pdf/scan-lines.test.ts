import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { beforeAll, describe, expect, it } from 'vitest';
import { fixWorker } from './ocr';
import { scanLines, toGreyscale } from './scan-lines';
import type { Measure, ReadLine } from './scan-lines';
import { Shaper } from './shape';
import type { Bitmap } from './types';

const require = createRequire(import.meta.url);
/** The photo was read at 250 dots an inch. */
const SCALE = 250 / 72;

let found: ReadLine[];
let measure: Measure;

beforeAll(async () => {
    found = JSON.parse(
        await readFile(
            new URL('./fixtures/photo-lines.json', import.meta.url),
            'utf8',
        ),
    ) as ReadLine[];

    const shaper = new Shaper(async (file) => {
        const bytes = await readFile(
            new URL(`../../../fonts/${file}.ttf`, import.meta.url),
        );

        return new Uint8Array(
            bytes.buffer,
            bytes.byteOffset,
            bytes.length,
        ).slice();
    });

    await shaper.prepare([
        'LiberationSans-Regular',
        'LiberationSerif-Regular',
        'NotoSansThaana-Regular',
    ]);
    // Advance widths stand in for the ink widths the browser measures.
    measure = (text, file) => shaper.shape(text, [file], false).width;
});

const paper = (width: number, height: number): Bitmap => ({
    width,
    height,
    data: new Uint8ClampedArray(width * height * 4).fill(240),
});

describe('lines read off a photo', () => {
    const read = () => scanLines(found, paper(2067, 2925), SCALE, measure);

    it('splits table cells and leaves out table lines', () => {
        expect(read().map(({ text }) => text)).toEqual([
            'Invoice 2026-118',
            'Dear customer, please find the amount due below. Payment is due on 14 March 2026',
            'and should be made by bank transfer.',
            'Design work',
            'MVR 4,500.00',
            'Hosting',
            'MVR 1,200.00',
            'Thank you for your business.',
        ]);
    });

    it('leaves out specks at the ends of a cell', () => {
        // A border read as a backtick rather than a bar, as a browser once did.
        const specked = found.map((line) => ({
            ...line,
            words: line.words.map((word) =>
                word.text === '||' ? { ...word, text: '`' } : word,
            ),
        }));
        const texts = scanLines(specked, paper(2067, 2925), SCALE, measure);

        expect(texts.map(({ text }) => text)).toContain('MVR 1,200.00');
    });

    it('sizes text from the width of its words', () => {
        const size = (text: string) =>
            read().find((line) => line.text === text)?.size ?? 0;

        // The original invoice used 20, 12 and 11 points.
        expect(size('Invoice 2026-118')).toBeGreaterThan(18);
        expect(size('Invoice 2026-118')).toBeLessThan(23);
        expect(size('Thank you for your business.')).toBeCloseTo(12, -0.5);
        expect(size('MVR 4,500.00')).toBeCloseTo(size('MVR 1,200.00'), -0.5);
        expect(size('MVR 4,500.00')).toBeLessThan(13);
    });

    it('keeps what it clears clear of table lines', () => {
        const line = read().find(({ text }) => text === 'MVR 4,500.00');
        const scan = line?.scan;

        // The table's top line runs at about 160 points.
        expect(scan?.clear.y).toBeGreaterThan(162);
        expect(scan?.baseline).toBeGreaterThan(172);
        expect(line?.box.y).toBeGreaterThan(162);
    });

    it('lines up with the words it replaces', () => {
        const line = read().find(({ text }) => text === 'Hosting');

        expect(line?.start.x).toBeCloseTo(86.4, 0);
        expect(line?.start.y).toBe(line?.scan?.baseline);
        expect(line?.id).toMatch(/^s\d+$/);
    });

    it('takes the colours of the ink and the paper', () => {
        const image = paper(2067, 2925);
        const line = read().find(({ text }) => text === 'Hosting');
        const box = line?.box ?? { x: 0, y: 0, width: 0, height: 0 };

        // Dark blue strokes through the middle of the word.
        for (
            let y = Math.round((box.y + box.height * 0.3) * SCALE);
            y < (box.y + box.height * 0.7) * SCALE;
            y++
        ) {
            for (
                let x = Math.round(box.x * SCALE);
                x < (box.x + box.width) * SCALE;
                x += 3
            ) {
                image.data.set([20, 30, 120, 255], (y * image.width + x) * 4);
            }
        }

        const again = scanLines(found, image, SCALE, measure).find(
            ({ text }) => text === 'Hosting',
        );

        expect(again?.scan?.color).toEqual({ r: 20, g: 30, b: 120 });
        expect(again?.scan?.paper).toEqual({ r: 240, g: 240, b: 240 });
    });

    it('makes a greyscale picture for reading', () => {
        const picture = toGreyscale({
            width: 2,
            height: 1,
            data: new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255]),
        });

        expect(new TextDecoder().decode(picture.slice(0, 11))).toBe(
            'P5\n2 1\n255\n',
        );
        expect(Array.from(picture.slice(11))).toEqual([255, 0]);
    });
});

describe('the text reader', () => {
    it('can still fix the shipped worker', async () => {
        const source = await readFile(
            require.resolve('tesseract.js/dist/worker.min.js'),
            'utf8',
        );

        expect(fixWorker(source)).toContain('.code})).join("+")');
    });
});
