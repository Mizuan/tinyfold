/** Typefaces for new text. Each stands in for common PDF fonts of the same widths. */
export type FontFamily = 'sans' | 'serif' | 'mono' | 'humanist';

export type FontStyle = { bold: boolean; italic: boolean };

/** A font file's name in resources/fonts, without the extension. */
export type FontFile =
    | `${'LiberationSans' | 'LiberationSerif' | 'LiberationMono' | 'Carlito'}-${'Regular' | 'Bold' | 'Italic' | 'BoldItalic'}`
    | `NotoSansThaana-${'Regular' | 'Bold'}`;

export const fontFamilies: { value: FontFamily; label: string }[] = [
    { value: 'sans', label: 'Sans (like Arial)' },
    { value: 'serif', label: 'Serif (like Times)' },
    { value: 'humanist', label: 'Carlito (like Calibri)' },
    { value: 'mono', label: 'Mono (like Courier)' },
];

const FILES = {
    sans: 'LiberationSans',
    serif: 'LiberationSerif',
    mono: 'LiberationMono',
    humanist: 'Carlito',
} as const;

/** The file that draws a style. Dhivehi has one typeface, in two weights. */
export function fontFile(
    family: FontFamily,
    { bold, italic }: FontStyle,
    dhivehi: boolean,
): FontFile {
    if (dhivehi) {
        return bold ? 'NotoSansThaana-Bold' : 'NotoSansThaana-Regular';
    }

    const style = bold
        ? italic
            ? 'BoldItalic'
            : 'Bold'
        : italic
          ? 'Italic'
          : 'Regular';

    return `${FILES[family]}-${style}`;
}

const FLAG_FIXED = 1;
const FLAG_SERIF = 2;
const FLAG_ITALIC = 64;
const FLAG_FORCE_BOLD = 1 << 18;

export type FontMatch = FontStyle & {
    family: FontFamily;
    /** Same letter widths as the original, so single letters can be swapped. */
    sameWidths: boolean;
};

/** The closest font we have to one in the PDF, from its name and flags. */
export function matchFont(
    baseName: string,
    flags: number,
    weight: number,
): FontMatch {
    const name = baseName.replace(/^[A-Z]{6}\+/, '').toLowerCase();
    // PDFium guesses the weight, so only lean on it when the name says nothing.
    const nameless = /^(cidfont|font|f|tt|t)?[+_-]?[a-z]?\d*$/.test(name);
    const style = {
        bold:
            /bold|black|heavy|demi/.test(name) ||
            (nameless && weight >= 700) ||
            (flags & FLAG_FORCE_BOLD) !== 0,
        italic: /italic|oblique/.test(name) || (flags & FLAG_ITALIC) !== 0,
    };
    const twins: [RegExp, FontFamily][] = [
        [
            /^(arial(?!.*(narrow|unicode|black))|helvetica(?!.*(neue|cond))|liberationsans|arimo|nimbussans)/,
            'sans',
        ],
        [/^(times|tinos|liberationserif|nimbusrom)/, 'serif'],
        [/^(courier|cousine|liberationmono|nimbusmono)/, 'mono'],
        [/^(calibri|carlito)/, 'humanist'],
    ];
    const twin = twins.find(([pattern]) =>
        pattern.test(name.replace(/ /g, '')),
    );

    if (twin) {
        return { family: twin[1], sameWidths: true, ...style };
    }

    const family =
        (flags & FLAG_FIXED) !== 0 || /mono|consol|menlo|code/.test(name)
            ? 'mono'
            : /sans|gothic|verdana|tahoma|segoe|roboto|aptos/.test(name)
              ? 'sans'
              : (flags & FLAG_SERIF) !== 0 ||
                  /serif|georgia|garamond|cambria|roman|palatino|bookman|century|minion/.test(
                      name,
                  )
                ? 'serif'
                : 'sans';

    return { family, sameWidths: false, ...style };
}
