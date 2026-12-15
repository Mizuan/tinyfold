import type { ComponentProps, KeyboardEvent, ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { dhivehiKey } from './dhivehi-keyboard';
import type { Color } from './types';

/** A square icon button for the editor's toolbars and panels. */
export function IconButton({
    label,
    active = false,
    className,
    children,
    ...props
}: ComponentProps<'button'> & {
    label: string;
    active?: boolean;
    children: ReactNode;
}) {
    return (
        <button
            type="button"
            aria-label={label}
            title={label}
            className={cn(
                'inline-flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-lg text-foreground transition-colors outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-35 pointer-coarse:size-11 [&_svg]:size-4.5',
                active && 'bg-brand-soft text-brand-ink hover:bg-brand-soft',
                className,
            )}
            {...props}
        >
            {children}
        </button>
    );
}

export const INKS: { name: string; color: Color }[] = [
    { name: 'Black', color: { r: 17, g: 17, b: 17 } },
    { name: 'Blue', color: { r: 22, g: 56, b: 160 } },
    { name: 'Red', color: { r: 196, g: 30, b: 30 } },
];

export const toHex = ({ r, g, b }: Color) =>
    `#${[r, g, b].map((value) => Math.round(value).toString(16).padStart(2, '0')).join('')}`;

const fromHex = (hex: string): Color => ({
    r: parseInt(hex.slice(1, 3), 16),
    g: parseInt(hex.slice(3, 5), 16),
    b: parseInt(hex.slice(5, 7), 16),
});

/** A few ready colours and a picker for any other. */
export function ColorPicker({
    label,
    value,
    choices,
    onChange,
    custom = true,
}: {
    label: string;
    value: Color;
    choices: { name: string; color: Color }[];
    onChange: (color: Color) => void;
    custom?: boolean;
}) {
    const chosen = toHex(value);

    return (
        <div role="group" aria-label={label} className="flex items-center">
            {choices.map(({ name, color }) => (
                <button
                    key={name}
                    type="button"
                    aria-label={name}
                    title={name}
                    aria-pressed={toHex(color) === chosen}
                    onClick={() => onChange(color)}
                    className="flex size-8 cursor-pointer items-center justify-center rounded-full outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 pointer-coarse:size-11"
                >
                    <span
                        className={cn(
                            'size-5 rounded-full border border-black/15',
                            toHex(color) === chosen &&
                                'ring-2 ring-brand ring-offset-2 ring-offset-popover',
                        )}
                        style={{ backgroundColor: toHex(color) }}
                    />
                </button>
            ))}
            {custom && (
                <input
                    type="color"
                    aria-label={`${label}: any colour`}
                    title="Any colour"
                    value={chosen}
                    onChange={(event) => onChange(fromHex(event.target.value))}
                    className="ml-1 h-8 w-9 cursor-pointer rounded-md border border-input bg-transparent p-0.5 pointer-coarse:h-11"
                />
            )}
        </div>
    );
}

/** Type Dhivehi on an English keyboard: swaps each key as it's pressed. */
export function typeDhivehi(
    event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>,
    onChange: (text: string) => void,
): void {
    if (
        event.key.length !== 1 ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.nativeEvent.isComposing
    ) {
        return;
    }

    const letter = dhivehiKey(event.key);

    if (letter === event.key) {
        return;
    }

    const field = event.currentTarget;

    event.preventDefault();
    field.setRangeText(
        letter,
        field.selectionStart ?? field.value.length,
        field.selectionEnd ?? field.value.length,
        'end',
    );
    onChange(field.value);
}
