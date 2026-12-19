import { isRtl } from './direction';
import { fontUrl } from './font-urls';
import type { FontFamily, FontFile, FontStyle } from './fonts';
import { fontFile } from './fonts';

const loaded = new Map<FontFile, Promise<unknown>>();

export const familyOf = (file: FontFile) => `Tinyfold ${file}`;

/**
 * The CSS font for new text, loading its files on first use. Every file is
 * its own family, so the browser never fakes a bold or italic.
 */
export function cssFont(
    family: FontFamily,
    style: FontStyle,
    text: string,
): string {
    const own = fontFile(family, style, false);
    const dhivehi = fontFile(family, style, true);
    const files = isRtl(text) ? [dhivehi, own] : [own, dhivehi];

    files.forEach(loadFace);

    return files.map((file) => `"${familyOf(file)}"`).join(', ');
}

export function loadFace(file: FontFile): void {
    if (loaded.has(file) || typeof FontFace === 'undefined') {
        return;
    }

    const face = new FontFace(familyOf(file), `url("${fontUrl(file)}")`);

    document.fonts.add(face);
    loaded.set(
        file,
        face.load().catch(() => loaded.delete(file)),
    );
}
