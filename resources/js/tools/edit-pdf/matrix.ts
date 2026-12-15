import type { Box } from './types';

/** A PDF transform: x' = ax + cy + e, y' = bx + dy + f. */
export type Matrix = [number, number, number, number, number, number];

export type Point = { x: number; y: number };

export const apply = ([a, b, c, d, e, f]: Matrix, { x, y }: Point): Point => ({
    x: a * x + c * y + e,
    y: b * x + d * y + f,
});

/** The transform that does `first`, then `second`. */
export function compose(first: Matrix, second: Matrix): Matrix {
    const [a, b, c, d, e, f] = first;
    const [A, B, C, D, E, F] = second;

    return [
        a * A + b * C,
        a * B + b * D,
        c * A + d * C,
        c * B + d * D,
        e * A + f * C + E,
        e * B + f * D + F,
    ];
}

export function invert([a, b, c, d, e, f]: Matrix): Matrix {
    const det = a * d - b * c;

    return [
        d / det,
        -b / det,
        -c / det,
        a / det,
        (c * f - d * e) / det,
        (b * e - a * f) / det,
    ];
}

/** The upright box around a box after a transform. */
export function transformBox(matrix: Matrix, box: Box): Box {
    const corners = [
        { x: box.x, y: box.y },
        { x: box.x + box.width, y: box.y },
        { x: box.x, y: box.y + box.height },
        { x: box.x + box.width, y: box.y + box.height },
    ].map((corner) => apply(matrix, corner));
    const xs = corners.map((corner) => corner.x);
    const ys = corners.map((corner) => corner.y);
    const x = Math.min(...xs);
    const y = Math.min(...ys);

    return {
        x,
        y,
        width: Math.max(...xs) - x,
        height: Math.max(...ys) - y,
    };
}
