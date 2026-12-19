import type { CSSProperties } from 'react';
import { useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import { typeDhivehi } from './controls';
import { isRtl } from './direction';

/** Where the baseline sits below the top of a line box, in ems, per font. */
const baselines = new Map<string, number>();

function measureBaseline(family: string, lineHeight: number): number {
    const probe = document.createElement('div');
    const mark = document.createElement('span');

    probe.style.cssText = `position:absolute;visibility:hidden;top:0;left:0;font-family:${family};font-size:100px;line-height:${lineHeight};white-space:pre`;
    mark.style.cssText =
        'display:inline-block;width:1px;height:0;vertical-align:baseline';
    probe.append('x', mark);
    document.body.append(probe);

    const offset = mark.offsetTop / 100;

    probe.remove();

    return offset;
}

/**
 * The baseline of a font in a line box, measured once its files are in, so
 * typed text sits exactly on the line it replaces.
 */
export function useBaseline(family: string, lineHeight: number): number {
    const key = `${family}|${lineHeight}`;
    const [, setReady] = useState(0);

    useEffect(() => {
        if (baselines.has(key)) {
            return;
        }

        let current = true;

        void document.fonts.load(`100px ${family}`).finally(() => {
            baselines.set(key, measureBaseline(family, lineHeight));

            if (current) {
                setReady((count) => count + 1);
            }
        });

        return () => {
            current = false;
        };
    }, [key, family, lineHeight]);

    return baselines.get(key) ?? lineHeight * 0.8;
}

/**
 * Text typed straight onto the page. It grows with its words, so it can sit
 * exactly where they'll be drawn.
 */
export function InlineText({
    label,
    value,
    multiline,
    dhivehi,
    editable = true,
    placeholder,
    style,
    className,
    onChange,
    onDone,
}: {
    label: string;
    value: string;
    multiline: boolean;
    dhivehi: boolean;
    editable?: boolean;
    placeholder?: string;
    /** Font, size, colour and line height. */
    style: CSSProperties;
    className?: string;
    onChange?: (text: string) => void;
    onDone?: () => void;
}) {
    const field = useRef<HTMLTextAreaElement>(null);
    const rtl = isRtl(value) || (dhivehi && !value);

    useEffect(() => {
        const element = field.current;

        if (!editable || !element) {
            return;
        }

        element.focus({ preventScroll: true });
        element.setSelectionRange(element.value.length, element.value.length);
    }, [editable]);

    const shared =
        'col-start-1 row-start-1 m-0 block border-0 p-0 whitespace-pre [font-kerning:normal] [font-variant-ligatures:none] [text-rendering:geometricPrecision]';

    return (
        <span
            dir={rtl ? 'rtl' : 'ltr'}
            className={cn('grid', className)}
            style={style}
        >
            {/* Sizes the box: the words plus room for the cursor, or a new line. */}
            <span aria-hidden="true" className={cn(shared, 'invisible')}>
                {(value || placeholder || ' ') + ' '}
            </span>
            {editable ? (
                <textarea
                    ref={field}
                    aria-label={label}
                    value={value}
                    rows={1}
                    cols={1}
                    placeholder={placeholder}
                    dir={rtl ? 'rtl' : 'ltr'}
                    autoComplete="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    onPointerDown={(event) => event.stopPropagation()}
                    onChange={(event) =>
                        onChange?.(
                            multiline
                                ? event.target.value
                                : event.target.value.replace(/\s*\n\s*/g, ' '),
                        )
                    }
                    onKeyDown={(event) => {
                        const finish =
                            event.key === 'Escape' ||
                            (event.key === 'Enter' &&
                                !event.nativeEvent.isComposing &&
                                (!multiline || event.metaKey || event.ctrlKey));

                        if (finish) {
                            event.preventDefault();
                            onDone?.();
                        } else if (dhivehi && onChange) {
                            typeDhivehi(event, onChange);
                        }
                    }}
                    className={cn(
                        shared,
                        'size-full resize-none overflow-hidden bg-transparent text-inherit outline-none placeholder:text-current/40',
                    )}
                    style={{
                        font: 'inherit',
                        lineHeight: 'inherit',
                        textAlign: 'inherit',
                    }}
                />
            ) : (
                <span className={shared}>{value}</span>
            )}
        </span>
    );
}
