/** Right-to-left letters: Hebrew, Arabic, Syriac, Thaana and their presentation forms. */
const RTL = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/;
/** Thaana vowel signs (fili) sit on the letter before them. */
const THAANA_MARK = /[\u07a6-\u07b0]/;
const LTR = /[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}]/u;
const DIGIT = /\p{Nd}/u;
/** Signs that stay with the number they touch, like 50% or $20. */
const NUMBER_SIGN = /[%‰$£€¥#°]/;
/** Single marks that join two numbers, like 4,500.00 or 14/03. */
const NUMBER_JOINER = /^[,.:/+-]$/;
const MIRRORED: Record<string, string> = {
    '(': ')',
    ')': '(',
    '[': ']',
    ']': '[',
    '{': '}',
    '}': '{',
    '<': '>',
    '>': '<',
    '«': '»',
    '»': '«',
};

export const isRtl = (text: string) => RTL.test(text);

export type PlacedChar = {
    char: string;
    /** Left edge of the glyph along the line. */
    start: number;
    end: number;
    /** Where the pen was; spaces PDFium guesses share it with a letter. */
    origin: number;
};

const BRACKETS = ['()', '[]', '{}', '\u00ab\u00bb'];

/**
 * PDFs disagree on which way round brackets are stored in right-to-left text,
 * so face each pair inwards, as seen on the page.
 */
function pairBrackets(tokens: { text: string }[]): void {
    for (const pair of BRACKETS) {
        const found = tokens.filter((token) => pair.includes(token.text));

        found
            .slice(0, found.length - (found.length % 2))
            .forEach((token, i) => {
                token.text = pair[i % 2];
            });
    }
}

/**
 * Turn right-to-left text, as laid out on the page, back into typing order.
 * PDFs store it in many orders, so only positions are trusted: letters run
 * right to left, numbers and Latin words inside them left to right, and each
 * vowel sign goes after the letter it sits on.
 */
export function readingOrder(chars: PlacedChar[], size: number): string {
    const letters = chars.filter(
        ({ char }) => char.trim() && !THAANA_MARK.test(char),
    );
    const marks = chars.filter(({ char }) => THAANA_MARK.test(char));

    if (!letters.length) {
        return marks.map((mark) => mark.char).join('');
    }

    const clusters = letters
        .map((letter) => ({ ...letter, marks: '' }))
        .sort((a, b) => a.start - b.start);

    for (const mark of marks) {
        const middle = (mark.start + mark.end) / 2;
        const distance = (cluster: PlacedChar) =>
            Math.abs((cluster.start + cluster.end) / 2 - middle);
        // Some PDFs store a letter and its sign as one glyph at one spot.
        const joined = clusters.find(
            ({ origin }) => Math.abs(origin - mark.origin) < size * 0.01,
        );
        const owner =
            joined ??
            clusters.reduce((best, cluster) =>
                distance(cluster) < distance(best) ? cluster : best,
            );

        owner.marks += mark.char;

        if (joined) {
            joined.start = Math.min(joined.start, mark.start);
            joined.end = Math.max(joined.end, mark.end);
        }
    }

    const spaces = chars.filter(({ char }) => !char.trim());
    /** Digits are often set with wide gaps, so they need a real space. */
    const apart = (left: PlacedChar, right: PlacedChar) =>
        right.start - left.end >
            size *
                (DIGIT.test(left.char) && DIGIT.test(right.char)
                    ? 0.4
                    : 0.25) ||
        spaces.some(
            ({ origin }) =>
                origin > left.end - size * 0.1 &&
                origin < right.start + size * 0.1 &&
                origin - left.origin > size * 0.1 &&
                right.origin - origin > size * 0.1,
        );

    type Token = { text: string; kind: 'rtl' | 'letter' | 'digit' | 'neutral' };
    const tokens: Token[] = [];

    clusters.forEach((cluster, i) => {
        const previous = clusters[i - 1];

        if (previous && apart(previous, cluster)) {
            tokens.push({ text: ' ', kind: 'neutral' });
        }

        tokens.push({
            text: cluster.char + cluster.marks,
            kind: RTL.test(cluster.char)
                ? 'rtl'
                : LTR.test(cluster.char)
                  ? 'letter'
                  : DIGIT.test(cluster.char)
                    ? 'digit'
                    : 'neutral',
        });
    });

    pairBrackets(tokens);

    tokens.forEach((token, i) => {
        if (
            NUMBER_SIGN.test(token.text) &&
            [tokens[i - 1], tokens[i + 1]].some(
                (near) => near?.kind === 'digit',
            )
        ) {
            token.kind = 'digit';
        }
    });

    // Punctuation and spaces inside left-to-right text belong to it. Numbers
    // on their own only join across a single mark: "12 14" is two numbers.
    let afterLetter = false;

    for (let i = 0; i < tokens.length; i++) {
        if (tokens[i].kind !== 'neutral') {
            afterLetter =
                tokens[i].kind === 'letter' ||
                (tokens[i].kind === 'digit' && afterLetter);
            continue;
        }

        let end = i;

        while (end < tokens.length && tokens[end].kind === 'neutral') {
            end++;
        }

        const before = tokens[i - 1]?.kind;
        const after = tokens[end]?.kind;
        const between = tokens
            .slice(i, end)
            .map((token) => token.text)
            .join('');
        const joins =
            (before === 'letter' || before === 'digit') &&
            (after === 'letter' || after === 'digit') &&
            (afterLetter || after === 'letter' || NUMBER_JOINER.test(between));

        if (joins) {
            tokens.slice(i, end).forEach((token) => (token.kind = before));
        } else {
            afterLetter = false;
        }

        i = end - 1;
    }

    const isLtr = (token: Token) =>
        token.kind === 'letter' || token.kind === 'digit';

    let text = '';

    for (let i = tokens.length - 1; i >= 0; i--) {
        if (!isLtr(tokens[i])) {
            text += MIRRORED[tokens[i].text] ?? tokens[i].text;
            continue;
        }

        let start = i;

        while (start > 0 && isLtr(tokens[start - 1])) {
            start--;
        }

        text += tokens
            .slice(start, i + 1)
            .map((token) => token.text)
            .join('');
        i = start;
    }

    return text;
}
