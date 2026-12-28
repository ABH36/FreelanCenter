/**
 * P4 S8 (FR-AI-08, the part without AI): theme colours from the pixels of a logo. Fixed arithmetic: the same picture
 * always gives the same colours. No DOM and no upload; the editor reads the file in the browser and passes the pixels.
 *
 * Every proposed set passes `contrastChecks` with every button style. A logo colour that is too light or too dark for
 * that is moved in lightness and keeps its hue (yellow turns to amber, as dark yellow is olive); `adjusted` says so.
 */
import { type Rgb, type ThemeColors, contrastRatio, parseHex, toHex } from './color';

/** Lightness 0..1, chroma 0 (grey) to about 0.32, hue in degrees (OKLCH, perceptually even). */
interface Lch {
  readonly l: number;
  readonly c: number;
  readonly h: number;
}
type Lab = readonly [number, number, number];

export interface LogoColor {
  readonly hex: string;
  /** Share of the logo's coloured area, 0..1. */
  readonly share: number;
}
export interface LogoColorSet {
  readonly name: 'White background' | 'Soft background' | 'Dark background';
  readonly colors: ThemeColors;
  /** The logo colours this set shows lighter or darker than they are in the logo. */
  readonly adjusted: readonly ('primary' | 'accent')[];
}
export interface LogoColors {
  /** The logo's own colours, most important first; empty for a black, white or grey logo. */
  readonly found: readonly LogoColor[];
  readonly sets: readonly LogoColorSet[];
}

/** Below this chroma people see grey; paper white, black print and shadows are not brand colours. */
const GREY_CHROMA = 0.04;
/** Colours closer than this are one colour (JPEG noise, soft edges, gradients). */
const SAME_COLOR = 0.1;
/** A colour with less of the coloured area is an edge or a speck. */
const MIN_SHARE = 0.05;
const MAX_FOUND = 4;
/** Two hues closer than this do not work as main colour and accent. */
const ACCENT_HUE = 30;

const toLinear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const fromLinear = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);

function rgbToLab([r, g, b]: Rgb): Lab {
  const [lr, lg, lb] = [toLinear(r / 255), toLinear(g / 255), toLinear(b / 255)];
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

const labToLch = ([l, a, b]: Lab): Lch => ({
  l,
  c: Math.hypot(a, b),
  h: ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360,
});

/** sRGB 0..1 of a colour; a value outside 0..1 means that a screen cannot show it. */
function lchToRgb({ l, c, h }: Lch): Rgb {
  const a = c * Math.cos((h * Math.PI) / 180);
  const b = c * Math.sin((h * Math.PI) / 180);
  const L = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const M = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const S = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    fromLinear(4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S),
    fromLinear(-1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S),
    fromLinear(-0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S),
  ];
}

/** The hex colour; chroma goes down until a screen can show it, so hue and lightness stay. */
function lchToHex(color: Lch): string {
  let c = color.c;
  let rgb = lchToRgb(color);
  while (c > 0 && rgb.some((v) => v < -0.001 || v > 1.001)) {
    c = Math.max(0, c - 0.004);
    rgb = lchToRgb({ ...color, c });
  }
  return toHex(rgb.map((v) => v * 255) as unknown as Rgb).toUpperCase();
}

const hexToLch = (hex: string) => labToLch(rgbToLab(parseHex(hex)));
const distance = (a: Lab, b: Lab) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const hueDistance = (a: number, b: number) => {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
};

interface Cluster {
  center: Lab;
  weight: number;
}

/** Groups weighted colours: the most frequent one starts a group, near ones join it, then the centres settle. */
function cluster(points: ReadonlyArray<{ lab: Lab; weight: number }>): Cluster[] {
  let centers: Lab[] = [];
  for (const p of points) if (centers.every((c) => distance(c, p.lab) >= SAME_COLOR)) centers.push(p.lab);
  let groups: Cluster[] = [];
  for (let round = 0; round < 8; round++) {
    const sums = centers.map(() => [0, 0, 0, 0]);
    for (const p of points) {
      let best = 0;
      for (let i = 1; i < centers.length; i++)
        if (distance(centers[i]!, p.lab) < distance(centers[best]!, p.lab)) best = i;
      const s = sums[best]!;
      for (let k = 0; k < 3; k++) s[k]! += p.lab[k]! * p.weight;
      s[3]! += p.weight;
    }
    groups = sums
      .filter((s) => s[3]! > 0)
      .map((s) => ({ center: [s[0]! / s[3]!, s[1]! / s[3]!, s[2]! / s[3]!] as const, weight: s[3]! }));
    centers = groups.map((g) => g.center);
  }
  return groups;
}

/** Colours of the visible, coloured pixels, most important first (large areas and strong colours). */
function findColors(pixels: ArrayLike<number>): LogoColor[] {
  // 32 steps per channel; the mean of each step keeps the exact colour of flat areas.
  const steps = new Map<number, [number, number, number, number]>();
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    if (pixels[i + 3]! < 128) continue;
    const [r, g, b] = [pixels[i]!, pixels[i + 1]!, pixels[i + 2]!];
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    const s = steps.get(key);
    if (s) {
      s[0] += r;
      s[1] += g;
      s[2] += b;
      s[3] += 1;
    } else steps.set(key, [r, g, b, 1]);
  }
  const points = [...steps.entries()]
    .map(([key, [r, g, b, n]]) => ({ key, rgb: [r / n, g / n, b / n] as Rgb, weight: n }))
    .map((p) => ({ ...p, lab: rgbToLab(p.rgb) }))
    .filter((p) => Math.hypot(p.lab[1], p.lab[2]) >= GREY_CHROMA)
    .sort((a, b) => b.weight - a.weight || a.key - b.key);
  const total = points.reduce((sum, p) => sum + p.weight, 0);
  if (total === 0) return [];
  // Not a brand colour: a trace of colour in a picture that is otherwise black, white or grey.
  const visible = [...steps.values()].reduce((sum, s) => sum + s[3], 0);
  if (total / visible < 0.005) return [];
  return cluster(points)
    .map((g) => ({ lch: labToLch(g.center), share: g.weight / total }))
    .filter((g) => g.share >= MIN_SHARE)
    .map((g) => ({ ...g, score: g.share * (0.4 + Math.min(1, g.lch.c / 0.15)) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_FOUND)
    .map((g) => ({ hex: lchToHex(g.lch), share: g.share }));
}

/** Yellows (about 70 to 115 degrees) look olive when they get darker; designers go to amber instead. */
const AMBER_HUE = 62;
function darkerHue(start: Lch, l: number): number {
  if (l >= start.l || start.h < 70 || start.h > 115) return start.h;
  return start.h - (start.h - AMBER_HUE) * Math.min(1, (start.l - l) / 0.25);
}

/** The same hue, moved in small steps of lightness until it reads on every background. */
function readable(hex: string, backgrounds: readonly string[], required: number): string {
  const ok = (h: string) => backgrounds.every((b) => contrastRatio(h, b) >= required);
  if (ok(hex)) return hex;
  const start = hexToLch(hex);
  const step =
    contrastRatio('#000000', backgrounds[0]!) > contrastRatio('#FFFFFF', backgrounds[0]!) ? -0.01 : 0.01;
  for (let l = start.l + step; l > 0 && l < 1; l += step) {
    const moved = lchToHex({ ...start, l, h: darkerHue(start, l) });
    if (ok(moved)) return moved;
  }
  return step < 0 ? '#000000' : '#FFFFFF';
}

/** Null when the picture has no visible pixel. `pixels`: red, green, blue, alpha, as a canvas gives them. */
export function logoColors(pixels: ArrayLike<number>): LogoColors | null {
  let visible = false;
  for (let i = 3; i < pixels.length && !visible; i += 4) visible = pixels[i]! >= 128;
  if (!visible) return null;

  const found = findColors(pixels);
  const main = found[0]?.hex;
  const mainLch: Lch = main ? hexToLch(main) : { l: 0.28, c: 0, h: 0 };
  const second = found.slice(1).find((f) => hueDistance(hexToLch(f.hex).h, mainLch.h) >= ACCENT_HUE)?.hex;
  const { h } = mainLch;
  // Tints for backgrounds and text: a hint of the main colour, none for a grey logo.
  const tint = (l: number, c: number) => lchToHex({ l, c: Math.min(c, mainLch.c), h });

  const build = (
    name: LogoColorSet['name'],
    base: Pick<ThemeColors, 'background' | 'surface' | 'secondary' | 'text'>,
    grey: string,
  ): LogoColorSet => {
    const on = [base.background, base.surface];
    // How far a colour must move to be the main one here. A second logo colour that fits much better takes its place:
    // blue buttons with a yellow accent, not olive buttons.
    const move = (hex: string) => Math.abs(hexToLch(readable(hex, on, 4.5)).l - hexToLch(hex).l);
    const swap =
      main !== undefined && second !== undefined && move(main) > 0.15 && move(second) < move(main) / 2;
    const own = swap
      ? { primary: second, accent: main }
      : { primary: main ?? grey, accent: second ?? main ?? grey };
    const primary = readable(own.primary, on, 4.5);
    const accent = second ? readable(own.accent, on, 3) : primary;
    return {
      name,
      colors: { primary, accent, ...base },
      adjusted: [
        ...(main && primary !== own.primary ? (['primary'] as const) : []),
        ...(second && accent !== own.accent ? (['accent'] as const) : []),
      ],
    };
  };
  const deep = tint(0.27, 0.07);
  const ink = tint(0.22, 0.02);
  return {
    found,
    sets: [
      build(
        'White background',
        { background: '#FFFFFF', surface: tint(0.97, 0.012), secondary: deep, text: ink },
        '#1F2937',
      ),
      build(
        'Soft background',
        { background: tint(0.985, 0.01), surface: tint(0.945, 0.03), secondary: deep, text: ink },
        '#1F2937',
      ),
      build(
        'Dark background',
        {
          background: tint(0.16, 0.015),
          surface: tint(0.225, 0.02),
          secondary: tint(0.92, 0.015),
          text: '#F9FAFB',
        },
        '#E5E7EB',
      ),
    ],
  };
}
