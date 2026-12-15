import type { Box, PageInfo } from './types';

export type Corner = 'nw' | 'ne' | 'sw' | 'se';

const MIN_SIDE = 6;

const clamp = (value: number, min: number, max: number) =>
    Math.min(Math.max(value, min), Math.max(min, max));

/** Move a box, keeping it on the page. */
export const moveBox = (
    box: Box,
    dx: number,
    dy: number,
    page: PageInfo,
): Box => ({
    ...box,
    x: clamp(box.x + dx, 0, page.width - box.width),
    y: clamp(box.y + dy, 0, page.height - box.height),
});

/** Drag a corner. With `keepShape` the sides stay in proportion. */
export function resizeBox(
    box: Box,
    corner: Corner,
    dx: number,
    dy: number,
    page: PageInfo,
    keepShape: boolean,
): Box {
    const west = corner.endsWith('w');
    const north = corner.startsWith('n');
    const right = box.x + box.width;
    const bottom = box.y + box.height;
    const maxWidth = west ? right : page.width - box.x;
    const maxHeight = north ? bottom : page.height - box.y;
    let width = clamp(box.width + (west ? -dx : dx), MIN_SIDE, maxWidth);
    let height = clamp(box.height + (north ? -dy : dy), MIN_SIDE, maxHeight);

    if (keepShape) {
        const ratio = box.width / box.height;
        // Follow whichever side was dragged further.
        const wanted =
            Math.abs(width / box.width - 1) > Math.abs(height / box.height - 1)
                ? width
                : height * ratio;

        width = clamp(wanted, MIN_SIDE, Math.min(maxWidth, maxHeight * ratio));
        height = width / ratio;
    }

    return {
        x: west ? right - width : box.x,
        y: north ? bottom - height : box.y,
        width,
        height,
    };
}

/** Where a new picture goes: in the middle of `around`, no bigger than asked. */
export function placePicture(
    picture: { width: number; height: number },
    longest: number,
    around: { x: number; y: number },
    page: PageInfo,
): Box {
    const scale = Math.min(
        longest / Math.max(picture.width, picture.height),
        (page.width * 0.9) / picture.width,
        (page.height * 0.9) / picture.height,
    );
    const width = picture.width * scale;
    const height = picture.height * scale;

    return moveBox(
        { x: around.x - width / 2, y: around.y - height / 2, width, height },
        0,
        0,
        page,
    );
}
