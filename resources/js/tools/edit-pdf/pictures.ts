import { decodeHeif, isHeif } from '@/lib/files';
import { hasTransparency, inkBounds, removePaper } from './ink';

/** A picture ready to place on a page. */
export type Picture = {
    blob: Blob;
    url: string;
    width: number;
    height: number;
};

const PHOTO_LIMIT = 2400;
const SIGNATURE_LIMIT = 1400;

function makeCanvas(width: number, height: number) {
    const canvas = document.createElement('canvas');

    canvas.width = Math.max(1, Math.round(width));
    canvas.height = Math.max(1, Math.round(height));

    const context = canvas.getContext('2d', { willReadFrequently: true });

    if (!context) {
        throw new Error('This browser cannot draw images.');
    }

    return { canvas, context };
}

/** Draw a photo upright, no larger than `limit` on its longest side. */
async function drawFile(file: File, limit: number) {
    const source = (await isHeif(file))
        ? await decodeHeif(file, 'image/png')
        : file;
    const bitmap = await createImageBitmap(source, {
        imageOrientation: 'from-image',
    });
    const scale = Math.min(1, limit / Math.max(bitmap.width, bitmap.height));
    const drawn = makeCanvas(bitmap.width * scale, bitmap.height * scale);

    drawn.context.imageSmoothingQuality = 'high';
    drawn.context.drawImage(
        bitmap,
        0,
        0,
        drawn.canvas.width,
        drawn.canvas.height,
    );
    bitmap.close();

    return drawn;
}

async function toPicture(
    canvas: HTMLCanvasElement,
    type: 'image/png' | 'image/jpeg',
): Promise<Picture> {
    const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, type, 0.92),
    );

    if (!blob) {
        throw new Error('This picture could not be used.');
    }

    return {
        blob,
        url: URL.createObjectURL(blob),
        width: canvas.width,
        height: canvas.height,
    };
}

/** Ready a photo or logo. See-through pictures stay see-through. */
export async function preparePicture(file: File): Promise<Picture> {
    const { canvas, context } = await drawFile(file, PHOTO_LIMIT);
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);

    return toPicture(
        canvas,
        hasTransparency(data) ? 'image/png' : 'image/jpeg',
    );
}

/** Read a photo or scan of a signature. */
export async function readSignature(file: File): Promise<ImageData> {
    const { canvas, context } = await drawFile(file, SIGNATURE_LIMIT);

    return context.getImageData(0, 0, canvas.width, canvas.height);
}

/**
 * Trim a signature to its ink, clearing the paper first unless `strength` is
 * null or the picture is see-through already. Null when nothing is left.
 */
export function cleanSignature(
    source: ImageData,
    strength: number | null,
): HTMLCanvasElement | null {
    const { width, height } = source;
    const image = new ImageData(source.data.slice(), width, height);

    if (strength !== null && !hasTransparency(image.data)) {
        removePaper(image.data, width, height, strength);
    }

    const bounds = inkBounds(image.data, width, height);

    if (!bounds) {
        return null;
    }

    const { canvas, context } = makeCanvas(bounds.width, bounds.height);

    context.putImageData(image, -bounds.x, -bounds.y);

    return canvas;
}

export const signaturePicture = (canvas: HTMLCanvasElement) =>
    toPicture(canvas, 'image/png');
