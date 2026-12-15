import type { Box } from './types';

const GRID = 24;

const luminance = (data: ArrayLike<number>, i: number) =>
    data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114;

const smoothstep = (from: number, to: number, value: number) => {
    const t = Math.min(1, Math.max(0, (value - from) / (to - from)));

    return t * t * (3 - 2 * t);
};

/**
 * The paper's brightness on a coarse grid. Photos of paper are rarely lit
 * evenly, so one level for the whole picture would leave shadows behind.
 */
function paperLevels(
    data: ArrayLike<number>,
    width: number,
    height: number,
): Float32Array {
    const levels = new Float32Array(GRID * GRID);

    for (let row = 0; row < GRID; row++) {
        for (let column = 0; column < GRID; column++) {
            const left = Math.floor((column * width) / GRID);
            const top = Math.floor((row * height) / GRID);
            const right = Math.max(
                left + 1,
                Math.floor(((column + 1) * width) / GRID),
            );
            const bottom = Math.max(
                top + 1,
                Math.floor(((row + 1) * height) / GRID),
            );
            const step = Math.max(1, Math.floor((right - left) / 12));
            const samples: number[] = [];

            for (let y = top; y < Math.min(bottom, height); y += step) {
                for (let x = left; x < Math.min(right, width); x += step) {
                    samples.push(luminance(data, (y * width + x) * 4));
                }
            }

            samples.sort((a, b) => a - b);
            levels[row * GRID + column] =
                samples[Math.floor(samples.length * 0.8)] ?? 255;
        }
    }

    // A thick stroke can fill a cell, so borrow the brightest neighbour.
    return levels.map((_, i) => {
        const row = Math.floor(i / GRID);
        const column = i % GRID;
        let best = 1;

        for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
                const y = row + dy;
                const x = column + dx;

                if (y >= 0 && y < GRID && x >= 0 && x < GRID) {
                    best = Math.max(best, levels[y * GRID + x]);
                }
            }
        }

        return best;
    });
}

/** Whether a picture already has see-through parts. */
export function hasTransparency(data: ArrayLike<number>): boolean {
    for (let i = 3; i < data.length; i += 4) {
        if (data[i] < 250) {
            return true;
        }
    }

    return false;
}

/**
 * Make the paper in a photo of a signature see-through, keeping the ink.
 * A higher `strength` (0 to 1) clears more; lower keeps fainter strokes.
 */
export function removePaper(
    data: Uint8ClampedArray,
    width: number,
    height: number,
    strength: number,
): void {
    const levels = paperLevels(data, width, height);
    const from = 0.06 + strength * 0.22;
    const to = from + 0.16;

    for (let y = 0; y < height; y++) {
        const gy = Math.min(
            GRID - 1,
            Math.max(0, ((y + 0.5) * GRID) / height - 0.5),
        );
        const y0 = Math.floor(gy);
        const y1 = Math.min(GRID - 1, y0 + 1);

        for (let x = 0; x < width; x++) {
            const gx = Math.min(
                GRID - 1,
                Math.max(0, ((x + 0.5) * GRID) / width - 0.5),
            );
            const x0 = Math.floor(gx);
            const x1 = Math.min(GRID - 1, x0 + 1);
            const top =
                levels[y0 * GRID + x0] * (1 - (gx - x0)) +
                levels[y0 * GRID + x1] * (gx - x0);
            const bottom =
                levels[y1 * GRID + x0] * (1 - (gx - x0)) +
                levels[y1 * GRID + x1] * (gx - x0);
            const paper = top * (1 - (gy - y0)) + bottom * (gy - y0);
            const i = (y * width + x) * 4;
            const light = luminance(data, i) / paper;
            // Coloured ink can be as bright as paper, so count colour too.
            const color =
                (Math.max(data[i], data[i + 1], data[i + 2]) -
                    Math.min(data[i], data[i + 1], data[i + 2])) /
                255;

            data[i + 3] = Math.round(
                255 * smoothstep(from, to, 1 - light + color * 0.35),
            );
        }
    }
}

/** The smallest box around everything that isn't see-through. */
export function inkBounds(
    data: ArrayLike<number>,
    width: number,
    height: number,
): Box | null {
    let left = width;
    let top = height;
    let right = -1;
    let bottom = -1;

    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            if (data[(y * width + x) * 4 + 3] > 40) {
                left = Math.min(left, x);
                right = Math.max(right, x);
                top = Math.min(top, y);
                bottom = Math.max(bottom, y);
            }
        }
    }

    return right < 0
        ? null
        : {
              x: left,
              y: top,
              width: right - left + 1,
              height: bottom - top + 1,
          };
}
