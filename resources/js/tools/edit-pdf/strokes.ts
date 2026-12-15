export type StrokePoint = { x: number; y: number; time: number };

export type Stroke = StrokePoint[];

type Pen = Pick<
    CanvasRenderingContext2D,
    'beginPath' | 'moveTo' | 'quadraticCurveTo' | 'stroke' | 'arc' | 'fill'
> & { lineWidth: number };

/** Pen width for a speed in pixels per millisecond: quick strokes are thinner. */
export const penWidth = (speed: number, base: number) =>
    base * Math.max(0.45, 1.25 - speed * 0.35);

/** Draw strokes as smooth, ink-like lines. */
export function drawStrokes(pen: Pen, strokes: Stroke[], base: number): void {
    for (const stroke of strokes) {
        if (stroke.length < 3) {
            const dot = stroke[0];

            if (dot) {
                pen.beginPath();
                pen.arc(dot.x, dot.y, base * 0.7, 0, Math.PI * 2);
                pen.fill();
            }

            continue;
        }

        let width = base;

        // Curves between midpoints stay smooth however far apart the points are.
        for (let i = 1; i < stroke.length - 1; i++) {
            const before = stroke[i - 1];
            const point = stroke[i];
            const after = stroke[i + 1];
            const from =
                i === 1
                    ? before
                    : {
                          x: (before.x + point.x) / 2,
                          y: (before.y + point.y) / 2,
                      };
            const to =
                i === stroke.length - 2
                    ? after
                    : {
                          x: (point.x + after.x) / 2,
                          y: (point.y + after.y) / 2,
                      };
            const speed =
                Math.hypot(after.x - before.x, after.y - before.y) /
                Math.max(1, after.time - before.time);

            width += (penWidth(speed, base) - width) * 0.3;
            pen.lineWidth = width;
            pen.beginPath();
            pen.moveTo(from.x, from.y);
            pen.quadraticCurveTo(point.x, point.y, to.x, to.y);
            pen.stroke();
        }
    }
}
