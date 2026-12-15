declare module 'bidi-js' {
    export type Bidi = {
        getEmbeddingLevels: (
            text: string,
            direction?: 'ltr' | 'rtl' | 'auto',
        ) => { levels: Uint8Array };
    };

    export default function bidiFactory(): Bidi;
}
