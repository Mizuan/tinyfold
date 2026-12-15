import {
    ImagePlus,
    MousePointer2,
    Redo2,
    Signature,
    Square,
    Type,
    Undo2,
    ZoomIn,
    ZoomOut,
} from 'lucide-react';
import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';
import { IconButton } from './controls';
import type { Mode } from './page-view';

export const ZOOMS = [1, 1.25, 1.5, 2, 3];

function ToolButton({
    label,
    icon: Icon,
    active = false,
    ...props
}: ComponentProps<'button'> & {
    label: string;
    icon: typeof Type;
    active?: boolean;
}) {
    return (
        <button
            type="button"
            aria-pressed={active}
            className={cn(
                'flex h-12 min-w-0 flex-1 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-xl px-1 text-xs font-medium transition-colors outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-40 sm:h-11 sm:flex-none sm:flex-row sm:gap-2 sm:px-3 sm:text-sm',
                active && 'bg-primary text-primary-foreground hover:bg-primary',
            )}
            {...props}
        >
            <Icon className="size-4.5 shrink-0" />
            {label}
        </button>
    );
}

/** The editor's tools, kept in reach while the pages scroll. */
export default function Toolbar({
    mode,
    onMode,
    onSignature,
    onPicture,
    canUndo,
    canRedo,
    onUndo,
    onRedo,
    zoom,
    onZoom,
    disabled,
}: {
    mode: Mode;
    onMode: (mode: Mode) => void;
    onSignature: () => void;
    onPicture: () => void;
    canUndo: boolean;
    canRedo: boolean;
    onUndo: () => void;
    onRedo: () => void;
    zoom: number;
    onZoom: (zoom: number) => void;
    disabled: boolean;
}) {
    const step = ZOOMS.indexOf(zoom);

    return (
        <div
            role="toolbar"
            aria-label="Editing tools"
            className="sticky top-[4.5rem] z-20 flex flex-col gap-1 rounded-2xl border border-border bg-card/95 p-1.5 shadow-sm backdrop-blur sm:flex-row sm:flex-wrap sm:items-center"
        >
            <div className="flex gap-1">
                <ToolButton
                    label="Edit"
                    icon={MousePointer2}
                    active={mode === 'select'}
                    disabled={disabled}
                    onClick={() => onMode('select')}
                />
                <ToolButton
                    label="Text"
                    icon={Type}
                    active={mode === 'text'}
                    disabled={disabled}
                    onClick={() => onMode('text')}
                />
                <ToolButton
                    label="Sign"
                    icon={Signature}
                    disabled={disabled}
                    onClick={onSignature}
                />
                <ToolButton
                    label="Picture"
                    icon={ImagePlus}
                    disabled={disabled}
                    onClick={onPicture}
                />
                <ToolButton
                    label="Cover"
                    icon={Square}
                    active={mode === 'cover'}
                    disabled={disabled}
                    onClick={() => onMode('cover')}
                />
            </div>
            <div className="flex items-center justify-center gap-0.5 sm:ml-auto">
                <IconButton
                    label="Undo"
                    disabled={!canUndo || disabled}
                    onClick={onUndo}
                >
                    <Undo2 />
                </IconButton>
                <IconButton
                    label="Redo"
                    disabled={!canRedo || disabled}
                    onClick={onRedo}
                >
                    <Redo2 />
                </IconButton>
                <IconButton
                    label="Zoom out"
                    disabled={step <= 0}
                    onClick={() => onZoom(ZOOMS[step - 1])}
                >
                    <ZoomOut />
                </IconButton>
                <span className="w-11 text-center text-xs text-muted-foreground tabular-nums">
                    {Math.round(zoom * 100)}%
                </span>
                <IconButton
                    label="Zoom in"
                    disabled={step >= ZOOMS.length - 1}
                    onClick={() => onZoom(ZOOMS[step + 1])}
                >
                    <ZoomIn />
                </IconButton>
            </div>
        </div>
    );
}
