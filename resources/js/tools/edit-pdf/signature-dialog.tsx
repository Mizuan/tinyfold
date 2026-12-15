import { ImagePlus, Undo2 } from 'lucide-react';
import type { PointerEvent } from 'react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import Segmented from '@/components/tools/segmented';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { ColorPicker, INKS, toHex } from './controls';
import { cleanSignature, readSignature, signaturePicture } from './pictures';
import type { Picture } from './pictures';
import { drawStrokes } from './strokes';
import type { Stroke } from './strokes';

const PEN = 3.2;
/** Draw at three times the size, so signatures print sharply. */
const DETAIL = 3;

/** Draw a signature or bring one in from a picture. */
export default function SignatureDialog({
    open,
    onOpenChange,
    recent,
    onUse,
    onReuse,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    /** Signatures made earlier, until the page is closed. */
    recent: { id: string; picture: Picture }[];
    onUse: (picture: Picture) => void;
    onReuse: (id: string) => void;
}) {
    const [source, setSource] = useState<'draw' | 'image'>('draw');

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="max-h-[92svh] overflow-y-auto sm:max-w-xl">
                <DialogHeader>
                    <DialogTitle className="font-display text-2xl font-bold tracking-tight">
                        Add a signature
                    </DialogTitle>
                    <DialogDescription>
                        It stays on this device and is forgotten when you close
                        the page.
                    </DialogDescription>
                </DialogHeader>

                {recent.length > 0 && (
                    <div>
                        <p className="mb-2 text-sm font-medium">Use again</p>
                        <div className="flex flex-wrap gap-2">
                            {recent.map(({ id, picture }) => (
                                <button
                                    key={id}
                                    type="button"
                                    aria-label="Use this signature again"
                                    onClick={() => onReuse(id)}
                                    className="flex h-16 w-32 cursor-pointer items-center justify-center rounded-xl border border-border bg-white p-2 outline-none hover:border-brand focus-visible:ring-[3px] focus-visible:ring-ring/50"
                                >
                                    <img
                                        src={picture.url}
                                        alt=""
                                        className="max-h-full max-w-full"
                                    />
                                </button>
                            ))}
                        </div>
                    </div>
                )}

                <Segmented
                    label="How to add it"
                    hideLabel
                    value={source}
                    onChange={setSource}
                    options={[
                        { value: 'draw', label: 'Draw' },
                        { value: 'image', label: 'From a picture' },
                    ]}
                />

                {source === 'draw' ? (
                    <DrawSignature onUse={onUse} />
                ) : (
                    <ImportSignature onUse={onUse} />
                )}
            </DialogContent>
        </Dialog>
    );
}

function DrawSignature({ onUse }: { onUse: (picture: Picture) => void }) {
    const canvas = useRef<HTMLCanvasElement>(null);
    const drawing = useRef(false);
    const [strokes, setStrokes] = useState<Stroke[]>([]);
    const [ink, setInk] = useState(INKS[0].color);

    useEffect(() => {
        const element = canvas.current;
        const context = element?.getContext('2d');

        if (!element || !context) {
            return;
        }

        const paint = () => {
            const { width, height } = element.getBoundingClientRect();

            element.width = Math.round(width * DETAIL);
            element.height = Math.round(height * DETAIL);
            context.scale(DETAIL, DETAIL);
            context.lineCap = 'round';
            context.lineJoin = 'round';
            context.strokeStyle = toHex(ink);
            context.fillStyle = toHex(ink);
            drawStrokes(context, strokes, PEN);
        };
        const observer = new ResizeObserver(paint);

        paint();
        observer.observe(element);

        return () => observer.disconnect();
    }, [strokes, ink]);

    const pointsOf = (event: PointerEvent): Stroke => {
        const box = event.currentTarget.getBoundingClientRect();
        const events = event.nativeEvent.getCoalescedEvents?.() ?? [];

        return (events.length ? events : [event.nativeEvent]).map((each) => ({
            x: each.clientX - box.left,
            y: each.clientY - box.top,
            time: each.timeStamp,
        }));
    };

    const use = async () => {
        const element = canvas.current;
        const context = element?.getContext('2d');

        if (!element || !context) {
            return;
        }

        const trimmed = cleanSignature(
            context.getImageData(0, 0, element.width, element.height),
            null,
        );

        if (trimmed) {
            onUse(await signaturePicture(trimmed));
        }
    };

    return (
        <div className="space-y-4">
            <div className="relative overflow-hidden rounded-2xl border border-border bg-white">
                <canvas
                    ref={canvas}
                    aria-label="Draw your signature here"
                    role="img"
                    className="block h-52 w-full cursor-crosshair touch-none"
                    onPointerDown={(event) => {
                        if (event.button !== 0) {
                            return;
                        }

                        event.currentTarget.setPointerCapture(event.pointerId);
                        drawing.current = true;

                        const points = pointsOf(event);

                        setStrokes((list) => [...list, points]);
                    }}
                    onPointerMove={(event) => {
                        if (!drawing.current) {
                            return;
                        }

                        const points = pointsOf(event);

                        setStrokes((list) => [
                            ...list.slice(0, -1),
                            [...(list.at(-1) ?? []), ...points],
                        ]);
                    }}
                    onPointerUp={() => (drawing.current = false)}
                    onPointerCancel={() => (drawing.current = false)}
                />
                <span className="pointer-events-none absolute inset-x-8 bottom-12 border-b border-dashed border-black/20" />
                {!strokes.length && (
                    <span className="pointer-events-none absolute inset-x-0 bottom-5 text-center text-sm text-black/50">
                        Sign with your finger, a pen or the mouse
                    </span>
                )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
                <ColorPicker
                    label="Ink"
                    value={ink}
                    choices={INKS}
                    custom={false}
                    onChange={setInk}
                />
                <Button
                    variant="ghost"
                    disabled={!strokes.length}
                    onClick={() => setStrokes((list) => list.slice(0, -1))}
                    className="h-11 rounded-full"
                >
                    <Undo2 className="size-4" />
                    Undo
                </Button>
                <Button
                    variant="ghost"
                    disabled={!strokes.length}
                    onClick={() => setStrokes([])}
                    className="h-11 rounded-full"
                >
                    Clear
                </Button>
                <Button
                    disabled={!strokes.length}
                    onClick={use}
                    className="ml-auto h-11 rounded-full px-6"
                >
                    Add signature
                </Button>
            </div>
        </div>
    );
}

function ImportSignature({ onUse }: { onUse: (picture: Picture) => void }) {
    const input = useRef<HTMLInputElement>(null);
    const preview = useRef<HTMLDivElement>(null);
    const result = useRef<HTMLCanvasElement | null>(null);
    const [source, setSource] = useState<ImageData | null>(null);
    const [clear, setClear] = useState(true);
    const [strength, setStrength] = useState(40);
    const [empty, setEmpty] = useState(false);

    useEffect(() => {
        const holder = preview.current;

        if (!source || !holder) {
            return;
        }

        // Wait for the slider to settle; large photos take a moment.
        const timer = setTimeout(() => {
            const cleaned = cleanSignature(
                source,
                clear ? strength / 100 : null,
            );

            result.current = cleaned;
            setEmpty(!cleaned);

            if (cleaned) {
                cleaned.className = 'max-h-full max-w-full';
                holder.replaceChildren(cleaned);
            } else {
                holder.replaceChildren();
            }
        }, 60);

        return () => clearTimeout(timer);
    }, [source, clear, strength]);

    const read = async (file: File | undefined) => {
        if (!file) {
            return;
        }

        try {
            setSource(await readSignature(file));
        } catch {
            toast.error('That picture could not be opened. Try a JPG or PNG.');
        }
    };

    return (
        <div className="space-y-4">
            <input
                ref={input}
                type="file"
                accept="image/*,.heic,.heif"
                className="sr-only"
                tabIndex={-1}
                aria-hidden="true"
                data-testid="signature-file"
                onChange={(event) => {
                    void read(event.target.files?.[0]);
                    event.target.value = '';
                }}
            />
            {source ? (
                <>
                    <div className="relative flex h-52 items-center justify-center rounded-2xl border border-border bg-white p-5">
                        <div
                            ref={preview}
                            className="flex size-full items-center justify-center"
                        />
                        {empty && (
                            <p className="absolute inset-x-6 text-center text-sm text-black/60">
                                Nothing is left. Move the slider to the left.
                            </p>
                        )}
                    </div>
                    <div className="flex items-center gap-2.5">
                        <Checkbox
                            id="clear-paper"
                            checked={clear}
                            onCheckedChange={(value) =>
                                setClear(value === true)
                            }
                        />
                        <Label htmlFor="clear-paper">
                            Remove the paper behind it
                        </Label>
                    </div>
                    {clear && (
                        <div>
                            <Label htmlFor="strength">How much to remove</Label>
                            <input
                                id="strength"
                                type="range"
                                min={0}
                                max={100}
                                value={strength}
                                onChange={(event) =>
                                    setStrength(Number(event.target.value))
                                }
                                className="mt-2 h-8 w-full accent-brand"
                            />
                        </div>
                    )}
                    <div className="flex items-center justify-between gap-2">
                        <Button
                            variant="ghost"
                            onClick={() => input.current?.click()}
                            className="h-11 rounded-full"
                        >
                            Choose another
                        </Button>
                        <Button
                            disabled={empty}
                            onClick={async () => {
                                if (result.current) {
                                    onUse(
                                        await signaturePicture(result.current),
                                    );
                                }
                            }}
                            className="h-11 rounded-full px-6"
                        >
                            Add signature
                        </Button>
                    </div>
                </>
            ) : (
                <button
                    type="button"
                    onClick={() => input.current?.click()}
                    className="flex h-52 w-full cursor-pointer flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed border-input px-6 text-center outline-none hover:border-foreground/30 focus-visible:ring-[3px] focus-visible:ring-ring/50"
                >
                    <ImagePlus className="size-8 text-brand" />
                    <span className="font-medium">Choose a picture</span>
                    <span className="text-sm text-muted-foreground">
                        A photo or scan of your signature on plain paper works
                        best
                    </span>
                </button>
            )}
        </div>
    );
}
