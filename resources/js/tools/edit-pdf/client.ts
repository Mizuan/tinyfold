import { spawnWorker } from '@/lib/worker';
import type { EditorReply, Replies, Requests } from './types';
import workerUrl from './worker?worker&url';

type Waiting = {
    resolve: (value: never) => void;
    reject: (error: Error) => void;
    onProgress?: (done: number, total: number) => void;
};

export type EditorClient = {
    request: <K extends keyof Requests>(
        kind: K,
        payload: Requests[K],
        onProgress?: (done: number, total: number) => void,
    ) => Promise<Replies[K]>;
    close: () => void;
};

/** Start the editor's worker. It keeps one PDF open until `close`. */
export function startEditor(): EditorClient {
    const worker = spawnWorker(workerUrl);
    const waiting = new Map<number, Waiting>();
    let lastId = 0;

    worker.onmessage = ({ data }: MessageEvent<EditorReply>) => {
        const job = waiting.get(data.id);

        if (!job) {
            return;
        }

        if (data.type === 'progress') {
            job.onProgress?.(data.done, data.total);

            return;
        }

        waiting.delete(data.id);

        if (data.type === 'error') {
            job.reject(new Error(data.message));
        } else {
            job.resolve(data.value as never);
        }
    };

    worker.onerror = () => {
        waiting.forEach(({ reject }) =>
            reject(new Error('The editor stopped unexpectedly. Try again.')),
        );
        waiting.clear();
    };

    return {
        request: (kind, payload, onProgress) =>
            new Promise((resolve, reject) => {
                const id = ++lastId;

                waiting.set(id, { resolve, reject, onProgress });
                worker.postMessage({ id, kind, payload });
            }),
        close: () => worker.terminate(),
    };
}
