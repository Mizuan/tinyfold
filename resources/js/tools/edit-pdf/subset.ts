type SubsetExports = {
    memory: WebAssembly.Memory;
    malloc: (size: number) => number;
    free: (pointer: number) => void;
    hb_blob_create: (
        data: number,
        size: number,
        mode: number,
        userData: number,
        destroy: number,
    ) => number;
    hb_blob_destroy: (blob: number) => void;
    hb_blob_get_data: (blob: number, length: number) => number;
    hb_blob_get_length: (blob: number) => number;
    hb_face_create: (blob: number, index: number) => number;
    hb_face_destroy: (face: number) => void;
    hb_face_reference_blob: (face: number) => number;
    hb_set_add: (set: number, value: number) => void;
    hb_subset_input_create_or_fail: () => number;
    hb_subset_input_destroy: (input: number) => void;
    hb_subset_input_glyph_set: (input: number) => number;
    hb_subset_input_unicode_set: (input: number) => number;
    hb_subset_input_set: (input: number, set: number) => number;
    hb_subset_input_set_flags: (input: number, flags: number) => void;
    hb_subset_or_fail: (face: number, input: number) => number;
    _initialize?: () => void;
};

const MEMORY_WRITABLE = 2;
const KEEP_GLYPH_NUMBERS = 0x2;
const SET_DROP_TABLES = 3;
/** Layout tables only matter while shaping, which is done by now. */
const UNUSED_TABLES = ['GSUB', 'GPOS', 'GDEF', 'kern'];

export type Subsetter = (
    font: Uint8Array,
    glyphs: Iterable<number>,
    letters: Iterable<string>,
) => Uint8Array;

/** Cuts a font down to the glyphs a PDF uses, keeping their numbers. */
export async function createSubsetter(wasm: BufferSource): Promise<Subsetter> {
    const { instance } = await WebAssembly.instantiate(wasm);
    const hb = instance.exports as unknown as SubsetExports;

    hb._initialize?.();

    return (font, glyphs, letters) => {
        const data = hb.malloc(font.length);

        new Uint8Array(hb.memory.buffer).set(font, data);

        const blob = hb.hb_blob_create(
            data,
            font.length,
            MEMORY_WRITABLE,
            0,
            0,
        );
        const face = hb.hb_face_create(blob, 0);
        const input = hb.hb_subset_input_create_or_fail();
        const glyphSet = hb.hb_subset_input_glyph_set(input);
        const letterSet = hb.hb_subset_input_unicode_set(input);
        const dropped = hb.hb_subset_input_set(input, SET_DROP_TABLES);

        hb.hb_subset_input_set_flags(input, KEEP_GLYPH_NUMBERS);

        for (const glyph of glyphs) {
            hb.hb_set_add(glyphSet, glyph);
        }

        for (const letter of letters) {
            hb.hb_set_add(letterSet, letter.codePointAt(0) ?? 0);
        }

        for (const tag of UNUSED_TABLES) {
            hb.hb_set_add(
                dropped,
                Array.from(tag).reduce(
                    (value, letter) => value * 256 + letter.charCodeAt(0),
                    0,
                ),
            );
        }

        const subset = hb.hb_subset_or_fail(face, input);

        try {
            if (!subset) {
                return font;
            }

            const result = hb.hb_face_reference_blob(subset);
            const start = hb.hb_blob_get_data(result, 0);
            const bytes = new Uint8Array(hb.memory.buffer).slice(
                start,
                start + hb.hb_blob_get_length(result),
            );

            hb.hb_blob_destroy(result);
            hb.hb_face_destroy(subset);

            return bytes;
        } finally {
            hb.hb_subset_input_destroy(input);
            hb.hb_face_destroy(face);
            hb.hb_blob_destroy(blob);
            hb.free(data);
        }
    };
}
