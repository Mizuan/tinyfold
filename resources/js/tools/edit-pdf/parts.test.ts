import { describe, expect, it } from 'vitest';
import { dhivehiKey } from './dhivehi-keyboard';
import { readingOrder } from './direction';
import { fontFile, matchFont } from './fonts';
import { change, countChanges, emptyHistory, redo, undo } from './history';
import { inkBounds, removePaper } from './ink';
import { groupLines, guessAlign, unchanged } from './lines';
import type { Piece } from './lines';
import { compose, invert, transformBox } from './matrix';
import type { Matrix } from './matrix';
import { moveBox, placePicture, resizeBox } from './place';
import type { Edits } from './types';

const page = { width: 600, height: 800 };

describe('typing Dhivehi on an English keyboard', () => {
    const type = (keys: string) => Array.from(keys, dhivehiKey).join('');

    it('follows the phonetic layout', () => {
        expect(type('divehi')).toBe('ދިވެހި');
        expect(type('jumula')).toBe('ޖުމުލަ');
        expect(type('SqTq')).toBe('ށްޓް');
    });

    it('leaves digits and spaces alone', () => {
        expect(type('12 34')).toBe('12 34');
    });

    it('can type every letter and vowel sign', () => {
        const typed = new Set(
            Array.from(
                'qwertyuiopasdfghjklzxcvbnmQWERTYUIOPASDFGHJKLZXCVBNM',
                dhivehiKey,
            ),
        );
        const letters = Array.from({ length: 0x7b0 - 0x780 + 1 }, (_, i) =>
            String.fromCharCode(0x780 + i),
        );

        expect(letters.filter((letter) => !typed.has(letter))).toEqual([]);
    });
});

/** Lay words out as drawn on the page, left to right, 10 units a letter. */
const place = (drawn: string) =>
    Array.from(drawn).flatMap((char, i) =>
        char === ' '
            ? []
            : [{ char, start: i * 10, end: i * 10 + 9, origin: i * 10 }],
    );

describe('reading right-to-left text off the page', () => {
    it('reads letters from the right', () => {
        expect(readingOrder(place('ރހދ'), 20)).toBe('ދހރ');
    });

    it('keeps numbers the right way round', () => {
        expect(readingOrder(place('4,500.00 ރހ'), 20)).toBe('ހރ 4,500.00');
    });

    it('keeps separate numbers apart', () => {
        expect(readingOrder(place('14 12 ރހ'), 20)).toBe('ހރ 12 14');
    });
});

const piece = (text: string, x: number, key = x): Piece => ({
    key,
    v: 100,
    angle: 0,
    size: 10,
    font: 1,
    chars: Array.from(text, (char, i) => ({
        char,
        u: x + i * 5,
        start: x + i * 5,
        end: x + i * 5 + 5,
    })),
});

describe('finding lines', () => {
    const found = (...pieces: Piece[]) =>
        groupLines(pieces).map(({ text }) => text);

    it('joins words and adds the spaces between them', () => {
        expect(found(piece('Hello', 0), piece('there', 28))).toEqual([
            'Hello there',
        ]);
    });

    it('joins letters that touch', () => {
        expect(found(piece('He', 0), piece('llo', 10))).toEqual(['Hello']);
    });

    it('keeps table columns apart', () => {
        expect(found(piece('Total', 0), piece('950.00', 60))).toEqual([
            'Total',
            '950.00',
        ]);
    });

    it('reads fake bold once', () => {
        expect(found(piece('Bold', 0, 1), piece('Bold', 0.3, 2))).toEqual([
            'Bold',
        ]);
    });

    it('finds what an edit left alone', () => {
        expect(unchanged('MVR 4,500.00', 'MVR 4,750.00')).toEqual({
            prefix: 6,
            suffix: 4,
        });
        expect(unchanged('aa', 'aaa')).toEqual({ prefix: 2, suffix: 0 });
    });

    it('spots a right-aligned column', () => {
        const row = (x: number, y: number) => ({
            x,
            y,
            width: 100 - x,
            height: 10,
        });

        expect(guessAlign(row(60, 0), [row(50, 20), row(40, 40)], false)).toBe(
            'right',
        );
    });
});

describe('matching fonts', () => {
    it('knows the twins of common fonts', () => {
        expect(matchFont('ABCDEF+Arial-BoldMT', 32, 400)).toEqual({
            family: 'sans',
            sameWidths: true,
            bold: true,
            italic: false,
        });
        expect(matchFont('TimesNewRomanPS-ItalicMT', 34, 400)).toMatchObject({
            family: 'serif',
            italic: true,
            sameWidths: true,
        });
        expect(matchFont('Calibri', 32, 400).family).toBe('humanist');
    });

    it('does not trust a guessed weight when the name is clear', () => {
        expect(matchFont('Georgia', 34, 700).bold).toBe(false);
        expect(matchFont('F1', 32, 700).bold).toBe(true);
    });

    it('has no italic Dhivehi', () => {
        expect(fontFile('serif', { bold: true, italic: true }, true)).toBe(
            'NotoSansThaana-Bold',
        );
    });
});

describe('transforms', () => {
    const turn: Matrix = [0, 2, -2, 0, 30, 40];

    it('undoes itself', () => {
        compose(turn, invert(turn)).forEach((value, i) =>
            expect(value).toBeCloseTo([1, 0, 0, 1, 0, 0][i]),
        );
    });

    it('keeps boxes upright', () => {
        expect(
            transformBox(turn, { x: 0, y: 0, width: 10, height: 5 }),
        ).toEqual({ x: 20, y: 40, width: 10, height: 20 });
    });
});

describe('placing things', () => {
    const box = { x: 100, y: 100, width: 200, height: 100 };

    it('stays on the page', () => {
        expect(moveBox(box, 900, -900, page)).toMatchObject({ x: 400, y: 0 });
    });

    it('resizes from the opposite corner and keeps the shape', () => {
        expect(resizeBox(box, 'nw', 100, 0, page, true)).toEqual({
            x: 200,
            y: 150,
            width: 100,
            height: 50,
        });
        expect(resizeBox(box, 'se', 50, 20, page, false)).toEqual({
            x: 100,
            y: 100,
            width: 250,
            height: 120,
        });
    });

    it('fits a new picture on the page', () => {
        const placed = placePicture(
            { width: 4000, height: 1000 },
            2000,
            { x: 0, y: 0 },
            page,
        );

        expect(placed.width).toBeCloseTo(540);
        expect(placed.height).toBeCloseTo(135);
        expect(placed).toMatchObject({ x: 0, y: 0 });
    });
});

describe('undo', () => {
    const edits = (text: string): Edits => ({
        lines: { 0: { 1: { text, align: 'left' } } },
        items: [],
    });

    it('takes back a run of typing in one step', () => {
        let history = change(emptyHistory, edits('a'), 'typing');

        history = change(history, edits('ab'), 'typing');
        expect(countChanges(history.present)).toBe(1);

        history = undo(history);
        expect(history.present).toBe(emptyHistory.present);
        expect(redo(history).present).toEqual(edits('ab'));
    });

    it('starts a new step after undoing', () => {
        const first = change(emptyHistory, edits('a'), 'typing');
        const again = change(undo(first), edits('b'), 'typing');

        expect(again.past).toHaveLength(1);
        expect(again.future).toEqual([]);
    });
});

describe('signatures from a photo', () => {
    it('clears shaded paper and keeps the ink', () => {
        const width = 120;
        const height = 60;
        const data = new Uint8ClampedArray(width * height * 4);

        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const ink = y >= 28 && y < 32 && x >= 40 && x < 80;
                // Darker towards the right, like a shadow.
                const paper = 240 - x;

                data.set(
                    [0, 1, 2].map(() => (ink ? 30 : paper)).concat(255),
                    (y * width + x) * 4,
                );
            }
        }

        removePaper(data, width, height, 0.5);

        expect(inkBounds(data, width, height)).toEqual({
            x: 40,
            y: 28,
            width: 40,
            height: 4,
        });
    });

    it('finds nothing on blank paper', () => {
        const data = new Uint8ClampedArray(50 * 50 * 4).fill(255);

        removePaper(data, 50, 50, 0.5);

        expect(inkBounds(data, 50, 50)).toBeNull();
    });
});
