/// <reference lib="webworker" />
import pdfiumUrl from '@embedpdf/pdfium/pdfium.wasm?url';
import subsetUrl from 'harfbuzzjs/dist/harfbuzz-subset.wasm?url';
import type { PdfEditor } from './editor';
import { fontUrl } from './font-urls';
import type { Bitmap, EditorReply, EditorRequest } from './types';

declare const self: DedicatedWorkerGlobalScope;

const post = (message: EditorReply, transfer: Transferable[] = []) =>
    self.postMessage(message, transfer);

async function download(url: string): Promise<ArrayBuffer> {
    const response = await fetch(new URL(url, import.meta.url));

    if (!response.ok) {
        throw new Error('Part of the editor did not load. Try again.');
    }

    return response.arrayBuffer();
}

async function encodeJpeg({ width, height, data }: Bitmap) {
    const canvas = new OffscreenCanvas(width, height);

    canvas
        .getContext('2d')
        ?.putImageData(new ImageData(data, width, height), 0, 0);

    const blob = await canvas.convertToBlob({
        type: 'image/jpeg',
        quality: 0.92,
    });

    return new Uint8Array(await blob.arrayBuffer());
}

let editor: Promise<PdfEditor> | null = null;

function start(): Promise<PdfEditor> {
    // Imported here, not above: HarfBuzz starts with a top-level await, and
    // messages that arrive before the worker listens are lost.
    editor ??= Promise.all([
        import('./editor'),
        download(pdfiumUrl),
        download(subsetUrl),
    ])
        .then(([engine, pdfium, subset]) =>
            engine.PdfEditor.start(
                { pdfium, subset },
                async (file) => new Uint8Array(await download(fontUrl(file))),
                encodeJpeg,
            ),
        )
        .catch((error: unknown) => {
            editor = null;
            throw error;
        });

    return editor;
}

const bytesOf = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());

async function handle(request: EditorRequest): Promise<void> {
    const { id, kind, payload } = request;
    const pdf = await start();

    switch (kind) {
        case 'open':
            post({
                id,
                type: 'done',
                value: pdf.open(await bytesOf(payload.file)),
            });
            break;
        case 'lines':
            post({ id, type: 'done', value: pdf.lines(payload.page) });
            break;
        case 'scan': {
            const value = pdf.scan(payload.page);

            post({ id, type: 'done', value }, value ? [value.data.buffer] : []);
            break;
        }
        case 'missing':
            post({ id, type: 'done', value: await pdf.missing(payload.text) });
            break;
        case 'render': {
            const value = await pdf.render(
                payload.page,
                payload.scale,
                payload.lines,
                payload.covers,
            );

            post({ id, type: 'done', value }, [value.bitmap.data.buffer]);
            break;
        }
        case 'save': {
            const assets: Record<string, Uint8Array> = {};

            for (const [key, blob] of Object.entries(payload.assets)) {
                assets[key] = await bytesOf(blob);
            }

            const value = await pdf.save(payload.edits, assets, (done, total) =>
                post({ id, type: 'progress', done, total }),
            );

            post({ id, type: 'done', value }, [value.bytes.buffer]);
            break;
        }
    }
}

// PDFium works on one document at a time, so jobs wait their turn.
let queue = Promise.resolve();

self.onmessage = ({ data }: MessageEvent<EditorRequest>) => {
    queue = queue.then(() =>
        handle(data).catch((error: unknown) =>
            post({
                id: data.id,
                type: 'error',
                message:
                    error instanceof Error &&
                    !(error instanceof WebAssembly.RuntimeError)
                        ? error.message
                        : 'Something went wrong while editing this PDF.',
            }),
        ),
    );
};
