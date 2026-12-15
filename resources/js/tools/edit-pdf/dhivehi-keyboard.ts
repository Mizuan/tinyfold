/** The phonetic Dhivehi layout most people use: the key's letter, then Shift. */
const KEYS =
    'qwertyuiop[]\\asdfghjkl;\'zxcvbnm,./QWERTYUIOP{}|ASDFGHJKL:"ZXCVBNM<>?()';
const THAANA = 'ްއެރތޔުިޮޕ][\\ަސދފގހޖކލ؛\'ޒ×ޗވބނމ،./ޤޢޭޜޓޠޫީޯ÷}{|ާށޑﷲޣޙޛޚޅ:"ޡޘޝޥޞޏޟ><؟)(';

const layout = new Map(Array.from(KEYS, (key, i) => [key, THAANA[i]]));

/** What a key on an English keyboard types in Dhivehi. */
export const dhivehiKey = (key: string): string => layout.get(key) ?? key;
