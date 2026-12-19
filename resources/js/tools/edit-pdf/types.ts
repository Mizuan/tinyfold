import type { FontFamily } from './fonts';
import type { Point } from './matrix';

export type Align = 'left' | 'center' | 'right';

export type Color = { r: number; g: number; b: number };

/** An upright box in points, from the page's top-left corner. */
export type Box = { x: number; y: number; width: number; height: number };

export type TextStyle = { font: FontFamily; bold: boolean; italic: boolean };

/** A line read off a scan or photo, and how to write over it. */
export type ScanLine = {
    /** Where the words are. */
    words: Box;
    /** What to clear: the words, with a little room around them. */
    clear: Box;
    /** Height of the baseline from the top of the page. */
    baseline: number;
    size: number;
    font: FontFamily;
    bold: boolean;
    color: Color;
    /** The paper's colour around the words. */
    paper: Color;
};

/** A line of text already in the PDF, or read off a scan. */
export type PageLine = {
    id: string;
    text: string;
    box: Box;
    /** Font size in points, as seen on the page. */
    size: number;
    rtl: boolean;
    /** How the line seems to be aligned with the lines around it. */
    align: Align;
    /** Where the baseline starts and ends on the page. */
    start: Point;
    end: Point;
    /** The closest font we have, for typing over the line. */
    style: TextStyle;
    color: Color;
    /** Only for lines read off a scan. */
    scan?: ScanLine;
    /** How sure the reading is, 0 to 100, for lines read off a scan. */
    confidence?: number;
};

/** New words for a line; empty text deletes it. */
export type LineEdit = { text: string; align: Align; scan?: ScanLine };

/** Edited lines by line id. */
export type LineEdits = Record<string, LineEdit>;

export type TextItem = {
    type: 'text';
    id: string;
    page: number;
    /** Where the text starts: its left edge, or its right edge for Dhivehi. */
    x: number;
    /** The top of the first line. */
    y: number;
    text: string;
    font: FontFamily;
    size: number;
    bold: boolean;
    italic: boolean;
    color: Color;
};

export type ImageItem = Box & {
    type: 'image';
    id: string;
    page: number;
    /** Key of the picture in the editor's assets. */
    asset: string;
};

/** A box that hides part of the page and removes what's under it. */
export type CoverItem = Box & {
    type: 'cover';
    id: string;
    page: number;
    color: Color;
};

export type Item = TextItem | ImageItem | CoverItem;

/** Everything changed so far. */
export type Edits = {
    /** Edited lines by page number (zero-based). */
    lines: Record<number, LineEdits>;
    items: Item[];
};

export type PageInfo = { width: number; height: number };

export type DocumentInfo = {
    pages: PageInfo[];
    /** Whether the PDF carries a digital signature, which editing breaks. */
    signed: boolean;
};

export type Bitmap = {
    width: number;
    height: number;
    data: Uint8ClampedArray<ArrayBuffer>;
};

/** How an edited line turned out. */
export type LineOutcome = {
    /** Where it is now; null once deleted. */
    box: Box | null;
    /** Letters its own font couldn't draw, '' when Dhivehi was redrawn. */
    substituted: string | null;
};

/** Edited lines by line id. */
export type LineOutcomes = Record<string, LineOutcome>;

export type RenderedPage = { bitmap: Bitmap; outcomes: LineOutcomes };

export type SavedPdf = {
    bytes: Uint8Array<ArrayBuffer>;
    /** Pages (zero-based) that don't look the same once saved. */
    changedPages: number[];
};

export type Requests = {
    open: { file: Blob };
    lines: { page: number };
    render: {
        page: number;
        scale: number;
        lines: LineEdits;
        covers: CoverItem[];
    };
    missing: { text: string };
    scan: { page: number };
    save: { edits: Edits; assets: Record<string, Blob> };
};

export type Replies = {
    open: DocumentInfo;
    lines: PageLine[];
    render: RenderedPage;
    missing: string[];
    /** The page drawn for reading, or null when it isn't a scan. */
    scan: Bitmap | null;
    save: SavedPdf;
};

export type EditorRequest = {
    [K in keyof Requests]: { id: number; kind: K; payload: Requests[K] };
}[keyof Requests];

export type EditorReply =
    | { id: number; type: 'progress'; done: number; total: number }
    | { id: number; type: 'done'; value: Replies[keyof Replies] }
    | { id: number; type: 'error'; message: string };
