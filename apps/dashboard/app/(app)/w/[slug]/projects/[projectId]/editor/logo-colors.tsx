'use client';
/**
 * P4 S8 (FR-AI-08, without AI): colours for the theme from a logo file. The file is read in the browser only: it is not
 * uploaded or kept, so this works without image storage. It proposes three sets; nothing changes until one is chosen,
 * and choosing one is a normal theme change (saved, previewed and undone like any other).
 */
import { useEffect, useRef, useState } from 'react';
import type { ThemeColors } from '@platform/ui/color';
import { type LogoColors, logoColors } from '@platform/ui/logo-colors';
import { UPLOAD_RULES } from '@/lib/asset-types';

/** Enough pixels to weigh the colours, few enough to be done at once on a phone. */
const MAX_SIDE = 160;

type Result =
  | { state: 'idle' }
  | { state: 'reading' }
  | { state: 'error'; message: string }
  | ({ state: 'done' } & Analysed);
interface Analysed {
  fileName: string;
  url: string;
  colors: LogoColors;
}

async function analyse(file: File): Promise<LogoColors | string> {
  if (!(UPLOAD_RULES.types as readonly string[]).includes(file.type))
    return 'Choose a PNG, JPEG or WebP file. Save a logo in another format as a PNG first.';
  if (file.size > UPLOAD_RULES.maxBytes) return 'This file is larger than 10 MB.';
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) return 'This browser cannot read the colours of a picture.';
    // Single pixels, not blends of neighbours, which would add colours that are not in the logo.
    context.imageSmoothingEnabled = false;
    context.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();
    return logoColors(context.getImageData(0, 0, width, height).data) ?? 'This picture is empty.';
  } catch {
    return 'This file could not be opened as a picture. Try saving the logo again as a PNG.';
  }
}

function Swatch({ hex, className }: { hex: string; className: string }) {
  return (
    <span
      aria-hidden
      className={`inline-block border border-slate-300 ${className}`}
      style={{ background: hex }}
    />
  );
}

export function LogoColorPicker({
  current,
  onChoose,
  disabled,
}: {
  current: ThemeColors;
  onChoose: (colors: ThemeColors) => void;
  disabled: boolean;
}) {
  const [result, setResult] = useState<Result>({ state: 'idle' });
  // The last chosen file wins, and the address of its picture is given back when it is no longer shown.
  const run = useRef(0);
  const shown = useRef<string | null>(null);
  const show = (next: Result) => {
    if (shown.current) URL.revokeObjectURL(shown.current);
    shown.current = next.state === 'done' ? next.url : null;
    setResult(next);
  };
  useEffect(
    () => () => {
      run.current += 1;
      if (shown.current) URL.revokeObjectURL(shown.current);
    },
    [],
  );

  const read = async (file: File) => {
    const mine = ++run.current;
    show({ state: 'reading' });
    const colors = await analyse(file);
    if (mine !== run.current) return;
    show(
      typeof colors === 'string'
        ? { state: 'error', message: colors }
        : { state: 'done', fileName: file.name, url: URL.createObjectURL(file), colors },
    );
  };

  return (
    <div>
      <p className="text-sm font-medium">Colours from your logo</p>
      <p className="text-xs text-slate-600">
        Choose the logo file (PNG, JPEG or WebP). It is read on this device only and not uploaded.
      </p>
      <label
        className={`mt-2 inline-flex rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium focus-within:ring-2 focus-within:ring-[var(--color-primary)] ${disabled ? 'opacity-50' : 'cursor-pointer hover:bg-slate-50'}`}
      >
        {result.state === 'done' ? 'Choose another logo' : 'Choose a logo'}
        <input
          type="file"
          accept={UPLOAD_RULES.accept}
          className="sr-only"
          disabled={disabled}
          onChange={(e) => {
            const file = e.target.files?.[0];
            // Empty again, so that choosing the same file twice counts.
            e.target.value = '';
            if (file) void read(file);
          }}
        />
      </label>
      {result.state === 'error' ? (
        <p role="alert" className="mt-2 text-xs text-red-700">
          {result.message}
        </p>
      ) : null}
      <div role="status" aria-live="polite" className="text-xs">
        {result.state === 'reading' ? <p className="mt-2 text-slate-600">Reading the colours…</p> : null}
        {result.state === 'done' ? (
          <div className="mt-2 flex items-center gap-3">
            <img
              src={result.url}
              alt={`Your logo, ${result.fileName}`}
              className="max-h-12 max-w-24 rounded border border-slate-200 bg-white object-contain"
            />
            {result.colors.found.length > 0 ? (
              <p>
                <span className="sr-only">Colours in the logo: </span>
                {result.colors.found.map((c) => (
                  <span key={c.hex} className="mr-2 inline-flex items-center gap-1 font-mono">
                    <Swatch hex={c.hex} className="size-4 rounded" />
                    {c.hex}
                  </span>
                ))}
              </p>
            ) : (
              <p>This logo is black, white or grey, so these sets are neutral.</p>
            )}
          </div>
        ) : null}
      </div>
      {result.state === 'done' ? (
        <ul aria-label="Colour sets from your logo" className="mt-2 space-y-2">
          {result.colors.sets.map((set) => {
            const inUse = Object.entries(set.colors).every(
              ([key, hex]) => current[key as keyof ThemeColors].toUpperCase() === hex,
            );
            return (
              <li
                key={set.name}
                className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-slate-200 p-2 text-xs"
              >
                <span aria-hidden className="flex">
                  {(['primary', 'accent', 'secondary', 'background', 'surface', 'text'] as const).map((k) => (
                    <Swatch key={k} hex={set.colors[k]} className="size-4" />
                  ))}
                </span>
                <span className="font-medium">{set.name}</span>
                <button
                  type="button"
                  disabled={disabled || inUse}
                  aria-label={inUse ? `${set.name} is in use` : `Use ${set.name}`}
                  onClick={() => onChoose({ ...set.colors })}
                  className="ml-auto rounded-md border border-slate-300 bg-white px-2.5 py-1 font-medium hover:bg-slate-50 disabled:opacity-50"
                >
                  {inUse ? 'In use' : 'Use'}
                </button>
                {set.adjusted.length > 0 ? (
                  <p className="basis-full text-slate-600">
                    {set.adjusted.length === 2 ? 'Two logo colours are' : 'One logo colour is'}{' '}
                    {set.name === 'Dark background' ? 'lighter' : 'darker'} here than in the logo, so that
                    text is easy to read.
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
