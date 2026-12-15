import type { FontFile } from './fonts';
import type { Pdfium } from './pdfium';

type Usage = { glyphs: Set<number>; letters: Set<string> };

/** The fonts added to one open document, and what was drawn with them. */
export class FontBook {
    readonly used = new Map<FontFile, Usage>();
    private handles = new Map<FontFile, number>();
    private readonly pdfium: Pdfium;
    private readonly document: number;
    private readonly bytes: (file: FontFile) => Uint8Array;

    constructor(
        pdfium: Pdfium,
        document: number,
        bytes: (file: FontFile) => Uint8Array,
    ) {
        this.pdfium = pdfium;
        this.document = document;
        this.bytes = bytes;
    }

    handle(file: FontFile): number {
        let handle = this.handles.get(file);

        if (!handle) {
            handle = this.pdfium.loadFont(this.document, this.bytes(file));
            this.handles.set(file, handle);
        }

        return handle;
    }

    note(file: FontFile, glyph: number, text: string): void {
        let usage = this.used.get(file);

        if (!usage) {
            usage = { glyphs: new Set(), letters: new Set() };
            this.used.set(file, usage);
        }

        usage.glyphs.add(glyph);

        for (const letter of text) {
            usage.letters.add(letter);
        }
    }

    close(): void {
        this.handles.forEach((handle) =>
            this.pdfium.api.FPDFFont_Close(handle),
        );
        this.handles.clear();
    }
}
