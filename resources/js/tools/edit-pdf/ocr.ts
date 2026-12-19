import divUrl from '@tesseract.js-data/div/4.0.0_best_int/div.traineddata.gz?url';
import engUrl from '@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz?url';
import type { Worker as Reader } from 'tesseract.js';
import workerSource from 'tesseract.js/dist/worker.min.js?raw';
import plainCoreUrl from 'tesseract.js-core/tesseract-core-lstm.wasm.js?url';
import simdCoreUrl from 'tesseract.js-core/tesseract-core-simd-lstm.wasm.js?url';
import type { ReadLine } from './scan-lines';

/** A tiny WebAssembly module that only validates where SIMD works. */
const SIMD_TEST = new Uint8Array([
    0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1,
    8, 0, 65, 0, 253, 15, 253, 98, 11,
]);

/** tesseract.js 7 names languages by their data, not their code, when given data. */
const LANGUAGE_NAMES =
    /("string"==typeof (\w+)\?\2:\2)\.data(\}\)\)\.join\("\+"\))/;

/** Tesseract's worker, fixed to start with languages handed to it. */
export function fixWorker(source: string): string {
    if (!LANGUAGE_NAMES.test(source)) {
        throw new Error('The text reader did not load. Try again.');
    }

    return source.replace(LANGUAGE_NAMES, '$1.code$3');
}

let reader: Promise<Reader> | null = null;
let workerAddress: string | null = null;

const absolute = (url: string) => new URL(url, window.location.href).href;

async function download(url: string): Promise<Uint8Array> {
    const response = await fetch(url);

    if (!response.ok) {
        throw new Error('The text reader did not load. Try again.');
    }

    return new Uint8Array(await response.arrayBuffer());
}

function start(): Promise<Reader> {
    reader ??= Promise.all([
        import('tesseract.js'),
        download(engUrl),
        download(divUrl),
    ])
        .then(([{ createWorker, OEM }, eng, div]) =>
            createWorker(
                [
                    { code: 'eng', data: eng },
                    { code: 'div', data: div },
                ],
                OEM.LSTM_ONLY,
                {
                    workerPath: (workerAddress ??= URL.createObjectURL(
                        new Blob([fixWorker(workerSource)], {
                            type: 'text/javascript',
                        }),
                    )),
                    workerBlobURL: false,
                    corePath: absolute(
                        WebAssembly.validate(SIMD_TEST)
                            ? simdCoreUrl
                            : plainCoreUrl,
                    ),
                    // Everything comes from this site and nothing is kept.
                    cacheMethod: 'none',
                },
            ),
        )
        .catch((error: unknown) => {
            reader = null;
            throw error;
        });

    return reader;
}

/** Read the lines on a greyscale page picture, all on this device. */
export async function readText(picture: Uint8Array): Promise<ReadLine[]> {
    const { data } = await (
        await start()
    ).recognize(new Blob([picture.slice()]), {}, { blocks: true, text: false });

    return (data.blocks ?? []).flatMap((block) =>
        block.paragraphs.flatMap((paragraph) => paragraph.lines),
    );
}

/** Stop the reader and give its memory back. */
export function stopReading(): void {
    const current = reader;

    reader = null;
    void current?.then((worker) => worker.terminate()).catch(() => undefined);
}
