import { drawShaped, editLine, fontsForEdit } from './edit-line';
import type { Target } from './edit-line';
import { FontBook } from './font-book';
import type { FontFile } from './fonts';
import { guessAlign } from './lines';
import type { LineGroup } from './lines';
import { compose, invert, transformBox } from './matrix';
import type { Matrix } from './matrix';
import { Pdfium } from './pdfium';
import { PrivateCopies } from './private-copies';
import { readPage } from './read-page';
import type { ReadPage } from './read-page';
import { lineHeight } from './row-height';
import { fontOrder, Shaper } from './shape';
import type { LoadFont } from './shape';
import { createSubsetter } from './subset';
import type { Subsetter } from './subset';
import { isRtl } from './direction';
import type {
    Bitmap,
    Box,
    CoverItem,
    DocumentInfo,
    Edits,
    Item,
    LineEdits,
    PageInfo,
    PageLine,
    RenderedPage,
    SavedPdf,
    LineOutcomes,
    TextItem,
} from './types';

export type EncodeJpeg = (image: Bitmap) => Promise<Uint8Array<ArrayBuffer>>;

const MAX_PIXELS = 16_000_000;
/** Longest side of the pictures compared after saving. */
const CHECK_SIZE = 900;

const boxOf = (group: LineGroup, toView: Matrix): Box => {
    const cos = Math.cos(group.angle);
    const sin = Math.sin(group.angle);

    return transformBox(compose([cos, sin, -sin, cos, 0, 0], toView), {
        x: group.start,
        y: group.v - group.size * 0.25,
        width: group.end - group.start,
        height: group.size * 1.15,
    });
};

/** Top to bottom, then left to right, so line ids and tab order are steady. */
const inReadingOrder = (groups: LineGroup[], toView: Matrix) =>
    groups
        .map((group) => ({ group, box: boxOf(group, toView) }))
        .sort(
            (a, b) => Math.round((a.box.y - b.box.y) / 3) || a.box.x - b.box.x,
        );

const isNested = (group: LineGroup, read: ReadPage) =>
    group.pieces.some((piece) => read.objects.get(piece.key)?.nested);

/** Share of pixels that clearly differ between two pictures. */
export function difference(a: Bitmap, b: Bitmap): number {
    let changed = 0;

    for (let i = 0; i < a.data.length; i += 4) {
        const worst = Math.max(
            Math.abs(a.data[i] - b.data[i]),
            Math.abs(a.data[i + 1] - b.data[i + 1]),
            Math.abs(a.data[i + 2] - b.data[i + 2]),
        );

        if (worst > 64) {
            changed++;
        }
    }

    return changed / (a.data.length / 4);
}

/** Opens one PDF, draws its pages with edits applied, and saves them. */
export class PdfEditor {
    private source: { pointer: number; size: number } | null = null;
    private document = 0;
    private fonts: FontBook | null = null;
    private pages: PageInfo[] = [];
    private readonly pdfium: Pdfium;
    private readonly subset: Subsetter;
    private readonly shaper: Shaper;
    private readonly encodeJpeg: EncodeJpeg;

    private constructor(
        pdfium: Pdfium,
        subset: Subsetter,
        loadFont: LoadFont,
        encodeJpeg: EncodeJpeg,
    ) {
        this.pdfium = pdfium;
        this.subset = subset;
        this.shaper = new Shaper(loadFont);
        this.encodeJpeg = encodeJpeg;
    }

    static async start(
        wasm: { pdfium: ArrayBuffer; subset: ArrayBuffer },
        loadFont: LoadFont,
        encodeJpeg: EncodeJpeg,
    ): Promise<PdfEditor> {
        return new PdfEditor(
            await Pdfium.start(wasm.pdfium),
            await createSubsetter(wasm.subset),
            loadFont,
            encodeJpeg,
        );
    }

    open(bytes: Uint8Array): DocumentInfo {
        this.close();

        const { api } = this.pdfium;
        const pointer = this.pdfium.put(bytes);

        this.source = { pointer, size: bytes.length };
        this.document = this.pdfium.openDocument(pointer, bytes.length);

        if (!this.document) {
            this.close();
            throw new Error('This PDF looks damaged.');
        }

        this.fonts = new FontBook(
            this.pdfium,
            this.document,
            this.shaper.bytes,
        );
        this.pages = Array.from(
            { length: api.FPDF_GetPageCount(this.document) },
            (_, i) =>
                this.pdfium.pageSize(this.document, i) ?? {
                    width: 595,
                    height: 842,
                },
        );

        return {
            pages: this.pages,
            signed: api.FPDF_GetSignatureCount(this.document) > 0,
        };
    }

    close(): void {
        this.fonts?.close();
        this.fonts = null;

        if (this.document) {
            this.pdfium.api.FPDF_CloseDocument(this.document);
            this.document = 0;
        }

        if (this.source) {
            this.pdfium.free(this.source.pointer);
            this.source = null;
        }
    }

    lines(index: number): PageLine[] {
        return this.withPage(this.document, index, (page) => {
            const lines = inReadingOrder(
                readPage(this.pdfium, page).groups,
                this.toView(page, index),
            );

            return lines.map(({ group, box }, i) => ({
                id: String(i),
                text: group.text,
                box,
                size: group.size,
                rtl: group.rtl,
                align: guessAlign(
                    box,
                    lines.filter((_, j) => j !== i).map((line) => line.box),
                    group.rtl,
                ),
            }));
        });
    }

    /** Draw a page with its line edits and covers; other items sit on top in the browser. */
    async render(
        index: number,
        scale: number,
        lines: LineEdits,
        covers: CoverItem[],
    ): Promise<RenderedPage> {
        const fonts = this.fonts;

        if (!fonts) {
            throw new Error('No PDF is open.');
        }

        await this.prepareFonts(index, lines, []);

        const drawIn = (document: number, book: FontBook) =>
            this.withPage(document, index, (page) => {
                const { outcomes } = this.apply(
                    {
                        pdfium: this.pdfium,
                        document,
                        page,
                        fonts: book,
                        shaper: this.shaper,
                    },
                    index,
                    lines,
                    covers,
                    {},
                );

                return { bitmap: this.draw(page, index, scale), outcomes };
            });

        return covers.length || this.editsInsideForm(index, lines)
            ? this.withFreshCopy(drawIn)
            : drawIn(this.document, fonts);
    }

    /** Clearing parts of a page changes the open PDF, so it's done in another. */
    private withFreshCopy<T>(use: (document: number, fonts: FontBook) => T): T {
        const { pointer, size } = this.source ?? { pointer: 0, size: 0 };
        const document = this.pdfium.openDocument(pointer, size);
        const fonts = new FontBook(this.pdfium, document, this.shaper.bytes);

        try {
            return use(document, fonts);
        } finally {
            fonts.close();
            this.pdfium.api.FPDF_CloseDocument(document);
        }
    }

    private editsInsideForm(index: number, lines: LineEdits): boolean {
        return (
            Object.keys(lines).length > 0 &&
            this.withPage(this.document, index, (page) => {
                const read = readPage(this.pdfium, page);

                return inReadingOrder(
                    read.groups,
                    this.toView(page, index),
                ).some(({ group }, i) => lines[i] && isNested(group, read));
            })
        );
    }

    /** Letters that none of the fonts for this text can draw. */
    async missing(text: string): Promise<string[]> {
        const files = fontOrder(
            'sans',
            { bold: false, italic: false },
            isRtl(text),
        );

        await this.shaper.prepare(files);

        return this.shaper.missing(text, files);
    }

    async save(
        edits: Edits,
        assets: Record<string, Uint8Array>,
        onPage?: (done: number, total: number) => void,
    ): Promise<SavedPdf> {
        const { api } = this.pdfium;
        const source = this.source;

        if (!source) {
            throw new Error('No PDF is open.');
        }

        const edited = this.pages
            .map((_, index) => ({
                index,
                lines: edits.lines[index] ?? {},
                items: edits.items.filter((item) => item.page === index),
            }))
            .filter(
                ({ lines, items }) => Object.keys(lines).length || items.length,
            );
        const total = edited.length * 2;
        const expected = new Map<number, Bitmap>();
        const used: FontBook['used'][] = [];

        // A first pass finds which glyphs are needed, so fonts stay small.
        for (const [i, { index, lines, items }] of edited.entries()) {
            await this.prepareFonts(index, lines, items);
            expected.set(
                index,
                this.withFreshCopy((document, fonts) =>
                    this.withPage(document, index, (page) => {
                        this.apply(
                            {
                                pdfium: this.pdfium,
                                document,
                                page,
                                fonts,
                                shaper: this.shaper,
                            },
                            index,
                            lines,
                            items,
                            assets,
                        );
                        used.push(fonts.used);

                        return this.draw(page, index, this.checkScale(index));
                    }),
                ),
            );
            onPage?.(i + 1, total);
        }

        const output = this.pdfium.openDocument(source.pointer, source.size);
        const small = new Map<FontFile, Uint8Array>();
        const fonts = new FontBook(this.pdfium, output, (file) => {
            const usages = used.flatMap((each) => each.get(file) ?? []);
            const bytes =
                small.get(file) ??
                this.subset(
                    this.shaper.bytes(file),
                    usages.flatMap(({ glyphs }) => [...glyphs]),
                    usages.flatMap(({ letters }) => [...letters]),
                );

            small.set(file, bytes);

            return bytes;
        });
        let bytes: Uint8Array<ArrayBuffer>;

        try {
            for (const [i, { index, lines, items }] of edited.entries()) {
                const page = api.FPDF_LoadPage(output, index);

                try {
                    const { photos } = this.apply(
                        {
                            pdfium: this.pdfium,
                            document: output,
                            page,
                            fonts,
                            shaper: this.shaper,
                        },
                        index,
                        lines,
                        items,
                        assets,
                    );
                    await this.recompress(page, photos);

                    if (!api.FPDFPage_GenerateContent(page)) {
                        throw new Error('A page could not be saved.');
                    }
                } finally {
                    api.FPDF_ClosePage(page);
                }

                onPage?.(edited.length + i + 1, total);
            }

            bytes = this.pdfium.save(output);
        } finally {
            fonts.close();
            api.FPDF_CloseDocument(output);
        }

        return this.finish(bytes, expected);
    }

    /**
     * Saves once more from the saved file, which leaves out what no page uses
     * any more (like copies that still hold covered words), and finds pages
     * that came out looking different from what was shown.
     */
    private finish(
        bytes: Uint8Array<ArrayBuffer>,
        expected: Map<number, Bitmap>,
    ): SavedPdf {
        const { api } = this.pdfium;
        const pointer = this.pdfium.put(bytes);
        const document = this.pdfium.openDocument(pointer, bytes.length);

        try {
            if (!document) {
                throw new Error('The PDF could not be saved.');
            }

            const changedPages = [...expected].flatMap(([index, before]) =>
                this.withPage(document, index, (page) =>
                    difference(
                        before,
                        this.draw(page, index, this.checkScale(index)),
                    ) > 0.001
                        ? [index]
                        : [],
                ),
            );

            return { bytes: this.pdfium.save(document), changedPages };
        } finally {
            if (document) {
                api.FPDF_CloseDocument(document);
            }

            this.pdfium.free(pointer);
        }
    }

    private withPage<T>(
        document: number,
        index: number,
        use: (page: number) => T,
    ): T {
        const page = this.pdfium.api.FPDF_LoadPage(document, index);

        if (!page) {
            throw new Error(`Page ${index + 1} could not be read.`);
        }

        try {
            return use(page);
        } finally {
            this.pdfium.api.FPDF_ClosePage(page);
        }
    }

    private toView(page: number, index: number): Matrix {
        const { width, height } = this.pages[index];

        return this.pdfium.pageMatrix(page, width, height);
    }

    private checkScale(index: number): number {
        const { width, height } = this.pages[index];

        return CHECK_SIZE / Math.max(width, height);
    }

    private draw(page: number, index: number, scale: number): Bitmap {
        const { width, height } = this.pages[index];
        const fit = Math.min(scale, Math.sqrt(MAX_PIXELS / (width * height)));
        const w = Math.max(1, Math.round(width * fit));
        const h = Math.max(1, Math.round(height * fit));

        return { width: w, height: h, data: this.pdfium.render(page, w, h) };
    }

    private async prepareFonts(
        index: number,
        lines: LineEdits,
        items: Item[],
    ): Promise<void> {
        const forItems = items.flatMap((item) =>
            item.type === 'text'
                ? fontOrder(item.font, item, isRtl(item.text))
                : [],
        );
        const forLines = Object.keys(lines).length
            ? this.withPage(this.document, index, (page) => {
                  const read = readPage(this.pdfium, page);

                  return inReadingOrder(
                      read.groups,
                      this.toView(page, index),
                  ).flatMap(({ group }, i) =>
                      lines[i] ? fontsForEdit(group, read, lines[i]) : [],
                  );
              })
            : [];

        await this.shaper.prepare([...new Set([...forItems, ...forLines])]);
    }

    /** Make every change to a loaded page. */
    private apply(
        target: Target,
        index: number,
        lines: LineEdits,
        items: Item[],
        assets: Record<string, Uint8Array>,
    ): { outcomes: LineOutcomes; photos: number[] } {
        const { api } = this.pdfium;
        const copies = new PrivateCopies(
            this.pdfium,
            this.document,
            target.document,
            target.page,
            index,
        );
        const toView = this.toView(target.page, index);
        const toPage = invert(toView);
        const outcomes: LineOutcomes = {};

        if (Object.keys(lines).length) {
            this.applyLines(target, copies, lines, toView, outcomes);
        }

        // Covers come first: clearing what's under them must not touch new items.
        const painted = new Map(
            items
                .filter((item) => item.type === 'cover')
                .map((cover) => [
                    cover.id,
                    copies.clear(transformBox(toPage, cover)),
                ]),
        );

        for (const item of items) {
            if (item.type === 'cover') {
                const box = painted.get(item.id) ?? transformBox(toPage, item);

                api.FPDFPage_InsertObject(
                    target.page,
                    this.pdfium.newRectangle(
                        box.x,
                        box.y,
                        box.width,
                        box.height,
                        item.color,
                    ),
                );
            } else if (item.type === 'image' && assets[item.asset]) {
                const image = this.pdfium.newImage(
                    target.document,
                    target.page,
                    assets[item.asset],
                );

                this.pdfium.setMatrix(
                    image,
                    compose(
                        [
                            item.width,
                            0,
                            0,
                            -item.height,
                            item.x,
                            item.y + item.height,
                        ],
                        toPage,
                    ),
                );
                api.FPDFPage_InsertObject(target.page, image);
            } else if (item.type === 'text') {
                this.drawText(target, item, toPage);
            }
        }

        return { outcomes, photos: copies.photos };
    }

    private applyLines(
        target: Target,
        copies: PrivateCopies,
        lines: LineEdits,
        toView: Matrix,
        outcomes: LineOutcomes,
    ): void {
        const { api } = this.pdfium;
        const read: ReadPage = readPage(this.pdfium, target.page);
        const waiting: number[] = [];
        const cleared: LineGroup[] = [];

        inReadingOrder(read.groups, toView).forEach(({ group }, i) => {
            const edit = lines[i];

            if (!edit || edit.text === group.text) {
                return;
            }

            const nested = isNested(group, read);
            const { substituted, afterRedaction, extent } = editLine(
                target,
                read,
                group,
                edit,
            );

            waiting.push(...afterRedaction);

            if (nested) {
                cleared.push(group);
            }

            outcomes[i] = {
                substituted,
                box: extent && boxOf({ ...group, ...extent }, toView),
            };
        });

        for (const group of cleared) {
            // A thin band through the letters, clear of the lines around them.
            const cos = Math.cos(group.angle);
            const sin = Math.sin(group.angle);
            const band = transformBox([cos, sin, -sin, cos, 0, 0], {
                x: group.start,
                y: group.v + group.size * 0.1,
                width: group.end - group.start,
                height: group.size * 0.25,
            });

            copies.clear(band);
        }

        for (const object of waiting) {
            api.FPDFPage_InsertObject(target.page, object);
        }
    }

    private drawText(target: Target, item: TextItem, toPage: Matrix): void {
        const rtl = isRtl(item.text);
        const files = fontOrder(item.font, item, rtl);
        const baseline = this.shaper.baseline(files[0], rtl);

        item.text.split('\n').forEach((text, row) => {
            if (!text.trim()) {
                return;
            }

            const shaped = this.shaper.shape(text, files, rtl);
            const x = rtl ? item.x - shaped.width * item.size : item.x;
            const y = item.y + (row * lineHeight(rtl) + baseline) * item.size;

            for (const object of drawShaped(
                target,
                shaped,
                text,
                item.size,
                compose([1, 0, 0, -1, x, y], toPage),
                item.color,
            )) {
                this.pdfium.api.FPDFPage_InsertObject(target.page, object);
            }
        });
    }

    /** Clearing part of a JPEG leaves raw pixels behind; make it a JPEG again. */
    private async recompress(page: number, photos: number[]): Promise<void> {
        const left = new Set(this.pdfium.objects(page));

        for (const photo of photos) {
            if (!left.has(photo) || this.pdfium.isJpeg(photo)) {
                continue;
            }

            const pixels = this.pdfium.imagePixels(photo);

            if (pixels) {
                this.pdfium.setImage(
                    page,
                    photo,
                    await this.encodeJpeg(pixels),
                );
            }
        }
    }
}
