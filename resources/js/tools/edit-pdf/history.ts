import type { Edits } from './types';

export type History = {
    past: Edits[];
    present: Edits;
    future: Edits[];
    /** What the last change was, so typing a word undoes in one step. */
    group: string | null;
};

const LIMIT = 200;

export const emptyHistory: History = {
    past: [],
    present: { lines: {}, items: [] },
    future: [],
    group: null,
};

/** Make a change. Changes in a row with the same `group` undo together. */
export function change(
    history: History,
    next: Edits,
    group: string | null = null,
): History {
    const joined = group !== null && group === history.group;

    return {
        past: joined
            ? history.past
            : [...history.past, history.present].slice(-LIMIT),
        present: next,
        future: [],
        group,
    };
}

export function undo(history: History): History {
    const previous = history.past.at(-1);

    return previous
        ? {
              past: history.past.slice(0, -1),
              present: previous,
              future: [history.present, ...history.future],
              group: null,
          }
        : history;
}

export function redo(history: History): History {
    const [next, ...future] = history.future;

    return next
        ? {
              past: [...history.past, history.present],
              present: next,
              future,
              group: null,
          }
        : history;
}

/** How many lines and added things differ from the original. */
export const countChanges = ({ lines, items }: Edits): number =>
    items.length +
    Object.values(lines).reduce(
        (sum, page) => sum + Object.keys(page).length,
        0,
    );
