import type { FontFile } from './fonts';

const urls = import.meta.glob<string>('../../../fonts/*.ttf', {
    query: '?url',
    import: 'default',
    eager: true,
});

/** Where the app serves a font file from. */
export const fontUrl = (file: FontFile) => urls[`../../../fonts/${file}.ttf`];
