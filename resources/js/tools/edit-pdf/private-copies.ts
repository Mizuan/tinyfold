import { compose, invert, transformBox } from './matrix';
import type { Matrix } from './matrix';
import { OBJECT_FORM, OBJECT_IMAGE } from './pdfium';
import type { Pdfium } from './pdfium';
import type { Box } from './types';

/** Covers grow at most this many points to hide half-cleared scan pixels. */
const MAX_GROWTH = 1.5;
/** Extra room over pictures, as viewers blur their pixels a little. */
const BLEED = 0.5;
/** Drawings can hold drawings; real ones don't go deeper than this. */
const MAX_DEPTH = 8;
/** 300 dots an inch, per point. */
const PRINT = 300 / 72;
const MAX_PIXELS = 36_000_000;

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/**
 * Clears parts of one page for good. Pages often share a picture or a drawing
 * (a letterhead, a repeated scan) and PDFium clears it where it's stored, so
 * the page first gets a copy of its own.
 */
export class PrivateCopies {
    /** Photos on the page that were solid JPEGs before part of them was cleared. */
    readonly photos: number[] = [];
    private readonly places = new Map<number, number>();
    private readonly pdfium: Pdfium;
    /** The untouched PDF to copy from. */
    private readonly original: number;
    private readonly document: number;
    private readonly page: number;
    private readonly index: number;

    /** Create it before the page changes: copies are found by position. */
    constructor(
        pdfium: Pdfium,
        original: number,
        document: number,
        page: number,
        index: number,
    ) {
        this.pdfium = pdfium;
        this.original = original;
        this.document = document;
        this.page = page;
        this.index = index;

        pdfium.objects(page).forEach((object, place) => {
            const type = pdfium.api.FPDFPageObj_GetType(object);

            if (type === OBJECT_IMAGE || type === OBJECT_FORM) {
                this.places.set(object, place);
            }
        });
    }

    /** Returns the box to paint over: whole pixels of any picture under it. */
    clear(box: Box): Box {
        const pixel = { x: 0, y: 0 };

        for (const object of this.pdfium.objects(this.page)) {
            if (this.touches(object, box)) {
                this.prepare(
                    this.places.has(object) ? this.separate(object) : object,
                    box,
                    IDENTITY,
                    pixel,
                );
            }
        }

        this.pdfium.redact(
            this.page,
            box.x,
            box.y,
            box.x + box.width,
            box.y + box.height,
        );

        const growX = pixel.x && Math.min(pixel.x + BLEED, MAX_GROWTH);
        const growY = pixel.y && Math.min(pixel.y + BLEED, MAX_GROWTH);

        return {
            x: box.x - growX,
            y: box.y - growY,
            width: box.width + growX * 2,
            height: box.height + growY * 2,
        };
    }

    private touches(object: number, box: Box): boolean {
        const bounds = this.pdfium.bounds(object);

        if (!bounds) {
            return this.places.has(object);
        }

        const [left, bottom, right, top] = bounds;

        return (
            left < box.x + box.width &&
            right > box.x &&
            bottom < box.y + box.height &&
            top > box.y
        );
    }

    /** Swap an object for a copy that nothing else in the PDF uses. */
    private separate(object: number): number {
        const { api } = this.pdfium;
        const place = this.places.get(object) ?? 0;
        const spare = this.pdfium.copyPage(
            this.original,
            this.index,
            this.document,
        );

        this.places.delete(object);

        if (!spare) {
            throw new Error('Part of this page could not be covered.');
        }

        const copy = api.FPDFPage_GetObject(spare.page, place);

        try {
            if (
                !copy ||
                api.FPDFPageObj_GetType(copy) !==
                    api.FPDFPageObj_GetType(object) ||
                !api.FPDFPage_RemoveObject(spare.page, copy)
            ) {
                throw new Error('Part of this page could not be covered.');
            }
        } finally {
            spare.close();
        }

        const at = this.pdfium.objects(this.page).indexOf(object);

        api.FPDFPage_RemoveObject(this.page, object);
        api.FPDFPageObj_Destroy(object);
        api.FPDFPage_InsertObjectAtIndex(this.page, copy, at);

        return copy;
    }

    /** Ready the pictures in an object for clearing, and size their pixels. */
    private prepare(
        object: number,
        box: Box,
        outer: Matrix,
        pixel: { x: number; y: number },
        depth = 0,
    ): void {
        const { api } = this.pdfium;
        const type = api.FPDFPageObj_GetType(object);
        const own = this.pdfium.matrix(object);

        if (!own) {
            return;
        }

        const matrix = compose(own, outer);

        if (type === OBJECT_FORM && depth < MAX_DEPTH) {
            const inside = transformBox(invert(own), box);

            for (let i = 0; i < api.FPDFFormObj_CountObjects(object); i++) {
                const child = api.FPDFFormObj_GetObject(object, i);

                if (this.touches(child, inside)) {
                    this.prepare(child, inside, matrix, pixel, depth + 1);
                }
            }
        } else if (type === OBJECT_IMAGE) {
            this.preparePicture(object, matrix, pixel, depth);
        }
    }

    private preparePicture(
        image: number,
        [a, b, c, d]: Matrix,
        pixel: { x: number; y: number },
        depth: number,
    ): void {
        const size = this.pdfium.pixelSize(image);

        if (!size) {
            return;
        }

        let { width, height } = size;

        if (this.pdfium.isSeeThrough(this.document, this.page, image)) {
            // PDFium loses masks when it clears a picture. They can be finer
            // than the picture itself, so keep at least print quality.
            if (!this.pdfium.isStencil(this.page, image)) {
                width = Math.max(width, Math.ceil(Math.hypot(a, b) * PRINT));
                height = Math.max(height, Math.ceil(Math.hypot(c, d) * PRINT));
            }

            const fit = Math.min(1, Math.sqrt(MAX_PIXELS / (width * height)));

            width = Math.round(width * fit);
            height = Math.round(height * fit);
            this.pdfium.bakePicture(
                this.document,
                this.page,
                image,
                width,
                height,
            );
        } else if (depth === 0 && this.pdfium.isJpeg(image)) {
            this.photos.push(image);
        }

        pixel.x = Math.max(pixel.x, Math.abs(a / width) + Math.abs(c / height));
        pixel.y = Math.max(pixel.y, Math.abs(b / width) + Math.abs(d / height));
    }
}
