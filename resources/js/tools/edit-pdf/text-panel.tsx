import {
    AlignCenter,
    AlignLeft,
    AlignRight,
    Bold,
    Copy,
    Italic,
    Minus,
    Plus,
    RotateCcw,
    Trash2,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { ColorPicker, IconButton, INKS, typeDhivehi } from './controls';
import { isRtl } from './direction';
import { fontFamilies } from './fonts';
import type { FontFamily } from './fonts';
import type { Align, LineEdit, PageLine, TextItem } from './types';

const ALIGNS: { value: Align; label: string; icon: typeof AlignLeft }[] = [
    { value: 'left', label: 'Keep the left edge in place', icon: AlignLeft },
    { value: 'center', label: 'Keep it centred', icon: AlignCenter },
    { value: 'right', label: 'Keep the right edge in place', icon: AlignRight },
];

const MIN_SIZE = 4;
const MAX_SIZE = 200;

/** The text box both panels share, with the Dhivehi keyboard. */
function TextField({
    label,
    value,
    rows,
    dhivehi,
    onChange,
    onDone,
}: {
    label: string;
    value: string;
    rows: number;
    dhivehi: boolean;
    onChange: (text: string) => void;
    onDone: () => void;
}) {
    const field = useRef<HTMLTextAreaElement>(null);

    useEffect(() => {
        const element = field.current;

        element?.focus({ preventScroll: true });
        element?.setSelectionRange(element.value.length, element.value.length);
    }, []);

    return (
        <textarea
            ref={field}
            aria-label={label}
            value={value}
            rows={rows}
            dir={isRtl(value) || (dhivehi && !value) ? 'rtl' : 'ltr'}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) =>
                onChange(
                    rows === 1
                        ? event.target.value.replace(/\s*\n\s*/g, ' ')
                        : event.target.value,
                )
            }
            onKeyDown={(event) => {
                const finish =
                    event.key === 'Escape' ||
                    (event.key === 'Enter' &&
                        !event.nativeEvent.isComposing &&
                        (rows === 1 || event.metaKey || event.ctrlKey));

                if (finish) {
                    event.preventDefault();
                    onDone();
                } else if (dhivehi) {
                    typeDhivehi(event, onChange);
                }
            }}
            className="block [field-sizing:content] w-full resize-none rounded-lg border border-input bg-background px-3 py-2 font-[system-ui,'Tinyfold_NotoSansThaana-Regular'] text-base outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        />
    );
}

function DhivehiToggle({
    active,
    onChange,
}: {
    active: boolean;
    onChange: (active: boolean) => void;
}) {
    return (
        <IconButton
            label="Type Dhivehi with an English keyboard"
            active={active}
            aria-pressed={active}
            // Keep the cursor in the text box.
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => onChange(!active)}
            className="w-auto px-2.5 text-sm font-semibold"
        >
            <span className="font-['Tinyfold_NotoSansThaana-Regular',system-ui]">
                {'ދި'}
            </span>
        </IconButton>
    );
}

function Note({ children }: { children: ReactNode }) {
    return (
        <p className="text-xs text-pretty text-muted-foreground" role="status">
            {children}
        </p>
    );
}

const MissingNote = ({ letters }: { letters: string[] }) =>
    letters.length > 0 && (
        <Note>
            {letters.join(' ')} can't be drawn: the fonts here cover English,
            other European languages and Dhivehi.
        </Note>
    );

/** Change the words of a line that's already in the PDF. */
export function LinePanel({
    line,
    edit,
    substituted,
    missing,
    dhivehi,
    onDhivehi,
    onChange,
    onRestore,
    onDone,
}: {
    line: PageLine;
    edit: LineEdit | undefined;
    /** Letters the PDF's own font lacks; '' when Dhivehi was redrawn. */
    substituted: string | null | undefined;
    missing: string[];
    dhivehi: boolean;
    onDhivehi: (active: boolean) => void;
    onChange: (edit: LineEdit, group: string) => void;
    onRestore: () => void;
    onDone: () => void;
}) {
    const text = edit?.text ?? line.text;
    const align = edit?.align ?? line.align;
    const changed = edit !== undefined;

    return (
        <div className="space-y-2.5">
            <TextField
                label="The words on this line"
                value={text}
                rows={1}
                dhivehi={dhivehi}
                onChange={(next) => onChange({ text: next, align }, 'typing')}
                onDone={onDone}
            />
            {changed && !text.trim() && (
                <Note>This line will be removed from the PDF.</Note>
            )}
            {substituted === '' && (
                <Note>
                    Dhivehi lines are redrawn in Noto Sans Thaana, so this one
                    may look a little different from the rest.
                </Note>
            )}
            {substituted && (
                <Note>
                    This PDF's font doesn't include{' '}
                    <span className="font-medium text-foreground">
                        {Array.from(substituted).join(' ')}
                    </span>
                    , so a similar font fills in.
                </Note>
            )}
            <MissingNote letters={missing} />
            <div className="flex flex-wrap items-center gap-x-0.5 gap-y-2">
                {ALIGNS.map(({ value, label, icon: Icon }) => (
                    <IconButton
                        key={value}
                        label={label}
                        active={align === value}
                        aria-pressed={align === value}
                        onClick={() =>
                            onChange({ text, align: value }, 'align')
                        }
                    >
                        <Icon />
                    </IconButton>
                ))}
                <DhivehiToggle active={dhivehi} onChange={onDhivehi} />
                <div className="ml-auto flex items-center gap-0.5">
                    {changed && (
                        <IconButton
                            label="Put the line back"
                            onClick={onRestore}
                        >
                            <RotateCcw />
                        </IconButton>
                    )}
                    <IconButton
                        label="Delete line"
                        onClick={() => {
                            onChange({ text: '', align }, 'delete');
                            onDone();
                        }}
                    >
                        <Trash2 />
                    </IconButton>
                    <Button
                        onClick={onDone}
                        className="ml-1 h-9 rounded-full px-4 pointer-coarse:h-11"
                    >
                        Done
                    </Button>
                </div>
            </div>
        </div>
    );
}

/** Write and style text added to the page. */
export function TextItemPanel({
    item,
    missing,
    dhivehi,
    onDhivehi,
    onChange,
    onDuplicate,
    onDelete,
    onDone,
}: {
    item: TextItem;
    missing: string[];
    dhivehi: boolean;
    onDhivehi: (active: boolean) => void;
    onChange: (patch: Partial<TextItem>, group: string) => void;
    onDuplicate: () => void;
    onDelete: () => void;
    onDone: () => void;
}) {
    const rtl = isRtl(item.text);

    return (
        <div className="space-y-2.5">
            <TextField
                label="Text"
                value={item.text}
                rows={2}
                dhivehi={dhivehi}
                onChange={(text) => onChange({ text }, 'typing')}
                onDone={onDone}
            />
            <MissingNote letters={missing} />
            <div className="flex flex-wrap items-center gap-x-1 gap-y-2">
                <select
                    aria-label="Font"
                    value={item.font}
                    disabled={rtl}
                    title={rtl ? 'Dhivehi uses Noto Sans Thaana' : 'Font'}
                    onChange={(event) =>
                        onChange(
                            { font: event.target.value as FontFamily },
                            'font',
                        )
                    }
                    className="h-9 min-w-0 flex-1 rounded-lg border border-input bg-background px-2 text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50 pointer-coarse:h-11"
                >
                    {fontFamilies.map(({ value, label }) => (
                        <option key={value} value={value}>
                            {label}
                        </option>
                    ))}
                </select>
                <SizeField
                    value={item.size}
                    onChange={(size) => onChange({ size }, 'size')}
                />
                <IconButton
                    label="Bold"
                    active={item.bold}
                    aria-pressed={item.bold}
                    onClick={() => onChange({ bold: !item.bold }, 'bold')}
                >
                    <Bold />
                </IconButton>
                <IconButton
                    label="Italic"
                    active={item.italic}
                    aria-pressed={item.italic}
                    disabled={rtl}
                    onClick={() => onChange({ italic: !item.italic }, 'italic')}
                >
                    <Italic />
                </IconButton>
            </div>
            <div className="flex flex-wrap items-center gap-x-0.5 gap-y-2">
                <ColorPicker
                    label="Text colour"
                    value={item.color}
                    choices={INKS}
                    onChange={(color) => onChange({ color }, 'color')}
                />
                <DhivehiToggle active={dhivehi} onChange={onDhivehi} />
                <div className="ml-auto flex items-center gap-0.5">
                    <IconButton label="Duplicate" onClick={onDuplicate}>
                        <Copy />
                    </IconButton>
                    <IconButton label="Delete" onClick={onDelete}>
                        <Trash2 />
                    </IconButton>
                    <Button
                        onClick={onDone}
                        className="ml-1 h-9 rounded-full px-4 pointer-coarse:h-11"
                    >
                        Done
                    </Button>
                </div>
            </div>
        </div>
    );
}

const clampSize = (size: number) =>
    Math.min(MAX_SIZE, Math.max(MIN_SIZE, Math.round(size * 2) / 2));

function SizeField({
    value,
    onChange,
}: {
    value: number;
    onChange: (size: number) => void;
}) {
    // What's being typed, which may not be a usable size yet.
    const [draft, setDraft] = useState<string | null>(null);

    return (
        <div
            role="group"
            aria-label="Text size"
            className="flex items-center rounded-lg border border-input bg-background"
        >
            <IconButton
                label="Smaller"
                onClick={() => onChange(clampSize(value - 1))}
                className="w-7 rounded-r-none pointer-coarse:w-9"
            >
                <Minus />
            </IconButton>
            <input
                aria-label="Text size in points"
                inputMode="decimal"
                value={draft ?? String(value)}
                onChange={(event) => {
                    const size = Number(event.target.value);

                    setDraft(event.target.value);

                    if (size >= MIN_SIZE && size <= MAX_SIZE) {
                        onChange(clampSize(size));
                    }
                }}
                onBlur={() => setDraft(null)}
                className={cn(
                    'w-9 bg-transparent text-center text-sm tabular-nums outline-none focus-visible:underline',
                )}
            />
            <IconButton
                label="Bigger"
                onClick={() => onChange(clampSize(value + 1))}
                className="w-7 rounded-l-none pointer-coarse:w-9"
            >
                <Plus />
            </IconButton>
        </div>
    );
}
