import { init } from '@embedpdf/pdfium';
import type { WrappedPdfiumModule } from '@embedpdf/pdfium';
import type { Matrix, Point } from './matrix';
import type { Color } from './types';

/** The parts of Emscripten's runtime the package's types leave out. */
type Heap = { HEAPU8: Uint8Array<ArrayBuffer> };

const FONT_TRUETYPE = 2;
const COLORSPACE_BGRA = 4;
const RENDER_ANNOTATIONS = 0x01;
const RENDER_RGBA = 0x10;
const SAVE_WHOLE_FILE = 2;

export const OBJECT_TEXT = 1;
export const OBJECT_IMAGE = 3;
export const OBJECT_FORM = 5;

/** PDFium with its memory handling tucked away. Handles are plain numbers. */
export class Pdfium {
    readonly api: WrappedPdfiumModule;
    /** Room for the few numbers PDFium hands back through pointers. */
    private readonly scratch: number;

    private constructor(api: WrappedPdfiumModule) {
        this.api = api;
        this.scratch = this.malloc(128);
    }

    static async start(wasm: ArrayBuffer): Promise<Pdfium> {
        const api = await init({ wasmBinary: wasm });

        api.PDFiumExt_Init();

        return new Pdfium(api);
    }

    private get heap() {
        return (this.api.pdfium as unknown as Heap).HEAPU8;
    }

    private malloc(size: number): number {
        const pointer = this.api.pdfium.wasmExports.malloc(size);

        if (!pointer) {
            throw new Error('This PDF needs more memory than the browser has.');
        }

        return pointer;
    }

    /** Copy bytes in; they stay until `free`. */
    put(bytes: Uint8Array): number {
        const pointer = this.malloc(Math.max(1, bytes.length));

        this.heap.set(bytes, pointer);

        return pointer;
    }

    free(pointer: number): void {
        this.api.pdfium.wasmExports.free(pointer);
    }

    private withText<T>(text: string, use: (pointer: number) => T): T {
        const size = (text.length + 1) * 2;
        const pointer = this.malloc(size);

        try {
            this.api.pdfium.stringToUTF16(text, pointer, size);

            return use(pointer);
        } finally {
            this.free(pointer);
        }
    }

    /** Call with pointers to `count` numbers and read them back. */
    private read(
        type: 'float' | 'double' | 'int',
        count: number,
        call: (...pointers: number[]) => unknown,
    ): number[] | null {
        const size = type === 'double' ? 8 : 4;
        const pointers = Array.from(
            { length: count },
            (_, i) => this.scratch + i * size,
        );

        if (!call(...pointers)) {
            return null;
        }

        const view = new DataView(this.heap.buffer);

        return pointers.map((pointer) =>
            type === 'double'
                ? view.getFloat64(pointer, true)
                : type === 'float'
                  ? view.getFloat32(pointer, true)
                  : view.getInt32(pointer, true),
        );
    }

    private withInts<T>(values: number[], use: (pointer: number) => T): T {
        new Int32Array(this.heap.buffer, this.scratch, values.length).set(
            values,
        );

        return use(this.scratch);
    }

    private withFloats<T>(values: number[], use: (pointer: number) => T): T {
        new Float32Array(this.heap.buffer, this.scratch, values.length).set(
            values,
        );

        return use(this.scratch);
    }

    /** `pointer` must stay valid for as long as the document is open. */
    openDocument(pointer: number, size: number): number {
        return this.api.FPDF_LoadMemDocument(pointer, size, '');
    }

    /** Page points (y up) to upright points from the top-left (y down). */
    pageMatrix(page: number, width: number, height: number): Matrix {
        // Asks for whole pixels on a huge page, then scales back down.
        const zoom = 1000;
        const at = (x: number, y: number) =>
            (
                this.read('int', 2, (px, py) =>
                    this.api.FPDF_PageToDevice(
                        page,
                        0,
                        0,
                        Math.round(width * zoom),
                        Math.round(height * zoom),
                        0,
                        x,
                        y,
                        px,
                        py,
                    ),
                ) ?? [0, 0]
            ).map((value) => value / zoom);
        const [e, f] = at(0, 0);
        const [ax, ay] = at(1000, 0);
        const [cx, cy] = at(0, 1000);

        return [
            (ax - e) / 1000,
            (ay - f) / 1000,
            (cx - e) / 1000,
            (cy - f) / 1000,
            e,
            f,
        ];
    }

    /** A page's upright size in points, without reading its contents. */
    pageSize(document: number, index: number) {
        const size = this.read('float', 2, (first) =>
            this.api.FPDF_GetPageSizeByIndexF(document, index, first),
        );

        return size && { width: size[0], height: size[1] };
    }

    render(page: number, width: number, height: number) {
        const size = width * height * 4;
        const pointer = this.malloc(size);

        try {
            const bitmap = this.api.FPDFBitmap_CreateEx(
                width,
                height,
                COLORSPACE_BGRA,
                pointer,
                width * 4,
            );

            this.api.FPDFBitmap_FillRect(
                bitmap,
                0,
                0,
                width,
                height,
                0xffffffff,
            );
            this.api.FPDF_RenderPageBitmap(
                bitmap,
                page,
                0,
                0,
                width,
                height,
                0,
                RENDER_ANNOTATIONS | RENDER_RGBA,
            );
            this.api.FPDFBitmap_Destroy(bitmap);

            return new Uint8ClampedArray(
                this.heap.slice(pointer, pointer + size).buffer,
            );
        } finally {
            this.free(pointer);
        }
    }

    charOrigin(textPage: number, index: number): Point | null {
        const at = this.read('double', 2, (x, y) =>
            this.api.FPDFText_GetCharOrigin(textPage, index, x, y),
        );

        return at && { x: at[0], y: at[1] };
    }

    /** Left, right, bottom and top of a letter's ink, in page points. */
    charBox(textPage: number, index: number): number[] | null {
        return this.read('double', 4, (left, right, bottom, top) =>
            this.api.FPDFText_GetCharBox(
                textPage,
                index,
                left,
                right,
                bottom,
                top,
            ),
        );
    }

    charMatrix(textPage: number, index: number): Matrix | null {
        return this.read('float', 6, (first) =>
            this.api.FPDFText_GetMatrix(textPage, index, first),
        ) as Matrix | null;
    }

    objects(page: number): number[] {
        return Array.from(
            { length: this.api.FPDFPage_CountObjects(page) },
            (_, i) => this.api.FPDFPage_GetObject(page, i),
        );
    }

    /** Put a copy of a page at the end of a document until it's closed. */
    copyPage(from: number, index: number, to: number) {
        const { api } = this;
        const end = api.FPDF_GetPageCount(to);
        const copied = this.withInts([index], (pointer) =>
            api.FPDF_ImportPagesByIndex(to, from, pointer, 1, end),
        );
        const page = copied ? api.FPDF_LoadPage(to, end) : 0;

        return (
            page && {
                page,
                close: () => {
                    api.FPDF_ClosePage(page);
                    api.FPDFPage_Delete(to, end);
                },
            }
        );
    }

    matrix(object: number): Matrix | null {
        return this.read('float', 6, (first) =>
            this.api.FPDFPageObj_GetMatrix(object, first),
        ) as Matrix | null;
    }

    setMatrix(object: number, matrix: Matrix): void {
        this.withFloats(matrix, (pointer) =>
            this.api.FPDFPageObj_SetMatrix(object, pointer),
        );
    }

    /** Left, bottom, right and top, in page points. */
    bounds(object: number): number[] | null {
        return this.read('float', 4, (left, bottom, right, top) =>
            this.api.FPDFPageObj_GetBounds(object, left, bottom, right, top),
        );
    }

    fillColor(object: number): (Color & { alpha: number }) | null {
        const color = this.read('int', 4, (r, g, b, a) =>
            this.api.FPDFPageObj_GetFillColor(object, r, g, b, a),
        );

        return (
            color && { r: color[0], g: color[1], b: color[2], alpha: color[3] }
        );
    }

    setFillColor(object: number, { r, g, b }: Color, alpha = 255): void {
        this.api.FPDFPageObj_SetFillColor(object, r, g, b, alpha);
    }

    fontSize(object: number): number {
        return (
            this.read('float', 1, (size) =>
                this.api.FPDFTextObj_GetFontSize(object, size),
            )?.[0] ?? 0
        );
    }

    fontName(font: number): string {
        const size = this.api.FPDFFont_GetBaseFontName(font, 0, 0);
        const pointer = this.malloc(Math.max(1, size));

        try {
            this.api.FPDFFont_GetBaseFontName(font, pointer, size);

            return this.api.pdfium.UTF8ToString(pointer, size);
        } finally {
            this.free(pointer);
        }
    }

    /** A letter's advance in ems. */
    letterWidth(font: number, letter: string): number {
        return (
            (this.read('float', 1, (width) =>
                this.api.FPDFFont_GetGlyphWidth(
                    font,
                    letter.codePointAt(0) ?? 0,
                    1000,
                    width,
                ),
            )?.[0] ?? 0) / 1000
        );
    }

    /** A letter's outline as text, to compare shapes; empty if it has none. */
    outline(font: number, letter: string): string {
        const path = this.api.FPDFFont_GetGlyphPath(
            font,
            letter.codePointAt(0) ?? 0,
            100,
        );

        if (!path) {
            return '';
        }

        const points: string[] = [];
        const count = this.api.FPDFGlyphPath_CountGlyphSegments(path);

        for (let i = 0; i < count; i++) {
            const segment = this.api.FPDFGlyphPath_GetGlyphPathSegment(path, i);
            const at = this.read('float', 2, (x, y) =>
                this.api.FPDFPathSegment_GetPoint(segment, x, y),
            );

            points.push((at ?? []).map((value) => value.toFixed(1)).join(','));
        }

        return points.join(' ');
    }

    /** Add a TrueType font whose glyph numbers are used as letter codes. */
    loadFont(document: number, bytes: Uint8Array): number {
        const pointer = this.put(bytes);

        try {
            return this.api.FPDFText_LoadFont(
                document,
                pointer,
                bytes.length,
                FONT_TRUETYPE,
                true,
            );
        } finally {
            this.free(pointer);
        }
    }

    newText(document: number, font: number, size: number, text: string) {
        const object = this.api.FPDFPageObj_CreateTextObj(document, font, size);

        this.withText(text, (pointer) =>
            this.api.FPDFText_SetText(object, pointer),
        );

        return object;
    }

    newGlyphs(document: number, font: number, size: number, ids: number[]) {
        const object = this.api.FPDFPageObj_CreateTextObj(document, font, size);
        const pointer = this.put(new Uint8Array(new Uint32Array(ids).buffer));

        try {
            this.api.FPDFText_SetCharcodes(object, pointer, ids.length);
        } finally {
            this.free(pointer);
        }

        return object;
    }

    newRectangle(
        x: number,
        y: number,
        width: number,
        height: number,
        color: Color,
    ): number {
        const object = this.api.FPDFPageObj_CreateNewRect(x, y, width, height);

        this.setFillColor(object, color);
        this.api.FPDFPath_SetDrawMode(object, 1, false);

        return object;
    }

    newImage(document: number, page: number, bytes: Uint8Array): number {
        const object = this.api.FPDFPageObj_NewImageObj(document);

        this.setImage(page, object, bytes);

        return object;
    }

    /** Put a JPEG or PNG in an image object, as it is. */
    setImage(page: number, object: number, bytes: Uint8Array): boolean {
        const pointer = this.put(bytes);
        const isPng = bytes[0] === 0x89;

        try {
            return isPng
                ? this.api.EPDFImageObj_SetPng(
                      page,
                      0,
                      object,
                      pointer,
                      bytes.length,
                  )
                : this.api.EPDFImageObj_SetJpeg(
                      page,
                      0,
                      object,
                      pointer,
                      bytes.length,
                  );
        } finally {
            this.free(pointer);
        }
    }

    pixelSize(image: number): { width: number; height: number } | null {
        const size = this.read('int', 2, (width, height) =>
            this.api.FPDFImageObj_GetImagePixelSize(image, width, height),
        );

        return size && { width: size[0], height: size[1] };
    }

    /** A picture as drawn, with any mask and colour applied. */
    private drawPicture(
        document: number,
        page: number,
        image: number,
        width: number,
        height: number,
    ): number {
        const matrix = this.matrix(image);

        // Straight, so a tilted picture's corners don't count as see-through.
        this.setMatrix(image, [width, 0, 0, height, 0, 0]);

        const bitmap = this.api.FPDFImageObj_GetRenderedBitmap(
            document,
            page,
            image,
        );

        if (matrix) {
            this.setMatrix(image, matrix);
        }

        return bitmap;
    }

    /** A one-colour picture that's see-through where it has no ink. */
    isStencil(page: number, image: number): boolean {
        this.api.FPDFImageObj_GetImageMetadata(image, page, this.scratch);

        const view = new DataView(this.heap.buffer, this.scratch);

        // One bit a pixel and no colour space of its own.
        return view.getUint32(16, true) === 1 && view.getInt32(20, true) === 0;
    }

    isSeeThrough(document: number, page: number, image: number): boolean {
        const { api } = this;
        const bitmap = this.drawPicture(document, page, image, 400, 400);

        if (!bitmap) {
            return false;
        }

        const width = api.FPDFBitmap_GetWidth(bitmap);
        const height = api.FPDFBitmap_GetHeight(bitmap);
        const stride = api.FPDFBitmap_GetStride(bitmap);
        const start = api.FPDFBitmap_GetBuffer(bitmap);
        const source = this.heap.subarray(start, start + stride * height);
        let found = false;

        for (let y = 1; y < height - 1 && !found; y++) {
            for (let x = 1; x < width - 1 && !found; x++) {
                found = source[y * stride + x * 4 + 3] < 250;
            }
        }

        api.FPDFBitmap_Destroy(bitmap);

        return found;
    }

    /** Merge a picture with its mask, which can be a different size. */
    bakePicture(
        document: number,
        page: number,
        image: number,
        width: number,
        height: number,
    ): void {
        const bitmap = this.drawPicture(document, page, image, width, height);

        if (bitmap) {
            this.api.FPDFImageObj_SetBitmap(0, 0, image, bitmap);
            this.api.FPDFBitmap_Destroy(bitmap);
        }
    }

    isJpeg(image: number): boolean {
        const count = this.api.FPDFImageObj_GetImageFilterCount(image);

        if (!count) {
            return false;
        }

        this.api.FPDFImageObj_GetImageFilter(
            image,
            count - 1,
            this.scratch,
            64,
        );

        return this.api.pdfium.UTF8ToString(this.scratch, 64) === 'DCTDecode';
    }

    /** An image object's own pixels as RGBA. */
    imagePixels(image: number) {
        const bitmap = this.api.FPDFImageObj_GetBitmap(image);

        if (!bitmap) {
            return null;
        }

        const width = this.api.FPDFBitmap_GetWidth(bitmap);
        const height = this.api.FPDFBitmap_GetHeight(bitmap);
        const stride = this.api.FPDFBitmap_GetStride(bitmap);
        const channels = stride >= width * 4 ? 4 : stride >= width * 3 ? 3 : 1;
        const start = this.api.FPDFBitmap_GetBuffer(bitmap);
        const source = this.heap.subarray(start, start + stride * height);
        const data = new Uint8ClampedArray(width * height * 4);

        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const from = y * stride + x * channels;
                const to = (y * width + x) * 4;
                const gray = channels === 1;

                data[to] = source[gray ? from : from + 2];
                data[to + 1] = source[gray ? from : from + 1];
                data[to + 2] = source[from];
                data[to + 3] = 255;
            }
        }

        this.api.FPDFBitmap_Destroy(bitmap);

        return { width, height, data };
    }

    /** Remove everything inside a box for good, pixels of images included. */
    redact(
        page: number,
        left: number,
        bottom: number,
        right: number,
        top: number,
    ): void {
        this.withFloats([left, top, right, bottom], (pointer) =>
            this.api.EPDFText_RedactInRect(page, pointer, true, false),
        );
    }

    save(document: number): Uint8Array<ArrayBuffer> {
        const chunks: Uint8Array[] = [];
        const runtime = this.api.pdfium;
        const write = runtime.addFunction(
            (_self: number, data: number, size: number) => {
                chunks.push(this.heap.slice(data, data + size));

                return 1;
            },
            'iiii',
        );

        try {
            const writer = new DataView(this.heap.buffer);

            writer.setInt32(this.scratch, 1, true);
            writer.setInt32(this.scratch + 4, write, true);

            if (
                !this.api.FPDF_SaveAsCopy(
                    document,
                    this.scratch,
                    SAVE_WHOLE_FILE,
                )
            ) {
                throw new Error('The PDF could not be saved.');
            }
        } finally {
            runtime.removeFunction(write);
        }

        const bytes = new Uint8Array(
            chunks.reduce((sum, chunk) => sum + chunk.length, 0),
        );
        let offset = 0;

        for (const chunk of chunks) {
            bytes.set(chunk, offset);
            offset += chunk.length;
        }

        return bytes;
    }
}
