import { describe, expect, it } from 'vitest';
import { type ThemeColors, contrastChecks, contrastRatio, parseHex, toHex } from './color';
import { type LogoColors, logoColors } from './logo-colors';

type Area = readonly [color: string, pixels: number, alpha?: number];
/** Pixels of flat areas, as a canvas gives them. */
function picture(...areas: Area[]): Uint8ClampedArray {
  const out: number[] = [];
  for (const [color, n, alpha = 255] of areas) {
    const [r, g, b] = parseHex(color);
    for (let i = 0; i < n; i++) out.push(r, g, b, alpha);
  }
  return Uint8ClampedArray.from(out);
}
const analyse = (...areas: Area[]) => logoColors(picture(...areas))!;
const problems = (colors: ThemeColors) =>
  (['solid', 'outline', 'ghost'] as const).flatMap((style) => contrastChecks(colors, style));
const near = (a: string, b: string) => {
  const [x, y] = [parseHex(a), parseHex(b)];
  return Math.max(...x.map((v, i) => Math.abs(v - y[i]!)));
};
function expectReadable(result: LogoColors) {
  expect(result.sets.map((s) => s.name)).toEqual(['White background', 'Soft background', 'Dark background']);
  for (const set of result.sets) {
    expect(problems(set.colors)).toEqual([]);
    for (const hex of Object.values(set.colors)) expect(hex).toMatch(/^#[0-9A-F]{6}$/);
  }
}
/** Hue 0..360, saturation and lightness 0..1. */
function hsl(h: number, s: number, l: number): string {
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return 255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
  };
  return toHex([f(0), f(8), f(4)]);
}

describe('logoColors (P4 S8)', () => {
  it('finds the brand colours and leaves out the paper, the print and the transparent part', () => {
    const r = analyse(
      ['#FFFFFF', 600],
      ['#111111', 200],
      ['#1D4ED8', 150],
      ['#F97316', 60],
      ['#00FF00', 900, 0],
    );
    expect(r.found).toHaveLength(2);
    expect(near(r.found[0]!.hex, '#1D4ED8')).toBeLessThanOrEqual(2);
    expect(near(r.found[1]!.hex, '#F97316')).toBeLessThanOrEqual(2);
    expect(r.found[0]!.share).toBeCloseTo(150 / 210, 2);
    expectReadable(r);
  });

  it('keeps a logo colour that reads well, and uses the second one as the accent', () => {
    const [white] = analyse(['#1D4ED8', 100], ['#C2410C', 40]).sets;
    expect(near(white!.colors.primary, '#1D4ED8')).toBeLessThanOrEqual(2);
    expect(near(white!.colors.accent, '#C2410C')).toBeLessThanOrEqual(2);
    expect(white!.adjusted).toEqual([]);
  });

  it('makes a light yellow darker on white and says so; on dark it stays', () => {
    const r = analyse(['#FFD60A', 100]);
    const [white, , dark] = r.sets;
    expect(white!.adjusted).toEqual(['primary']);
    expect(contrastRatio(white!.colors.primary, '#FFFFFF')).toBeGreaterThanOrEqual(4.5);
    expect(near(dark!.colors.primary, '#FFD60A')).toBeLessThanOrEqual(3);
    expect(dark!.adjusted).toEqual([]);
    expectReadable(r);
  });

  it('turns yellow to amber on white, not to olive', () => {
    const [r, g, b] = parseHex(analyse(['#FFD60A', 100]).sets[0]!.colors.primary);
    expect(r).toBeGreaterThan(g * 1.4);
    expect(g).toBeGreaterThan(b);
  });

  it('gives the buttons to the second logo colour where the first would have to change a lot', () => {
    const [white, , dark] = analyse(['#FFD60A', 300], ['#1D4ED8', 100]).sets;
    expect(near(white!.colors.primary, '#1D4ED8')).toBeLessThanOrEqual(2);
    expect(white!.adjusted).toEqual(['accent']);
    expect(near(dark!.colors.primary, '#FFD60A')).toBeLessThanOrEqual(3);
  });

  it('takes the colour of a coloured background with white letters', () => {
    const r = analyse(['#0F766E', 900], ['#FFFFFF', 100]);
    expect(near(r.found[0]!.hex, '#0F766E')).toBeLessThanOrEqual(2);
  });

  it('counts noise and soft edges as the colour they belong to', () => {
    const areas: Area[] = [['#FFFFFF', 500]];
    // A red with JPEG-like noise, and the blends of its edge with the white paper.
    for (let i = 0; i < 300; i++) areas.push([toHex([200 + (i % 9), 24 + (i % 7), 40 + (i % 5)]), 1]);
    for (let i = 1; i < 10; i++) areas.push([toHex([204 + i * 5, 27 + i * 22, 42 + i * 21]), 2]);
    const r = analyse(...areas);
    expect(r.found).toHaveLength(1);
    expect(near(r.found[0]!.hex, '#CC1B2A')).toBeLessThanOrEqual(6);
  });

  it.each([
    [
      'black on white',
      [
        ['#000000', 100],
        ['#FFFFFF', 300],
      ],
    ],
    ['white only', [['#FFFFFF', 300]]],
    [
      'greys',
      [
        ['#6B7280', 100],
        ['#D1D5DB', 100],
      ],
    ],
    [
      'a speck of colour',
      [
        ['#000000', 1000],
        ['#FF0000', 2],
      ],
    ],
  ] as Array<[string, Area[]]>)('offers neutral sets for a logo without a colour: %s', (_, areas) => {
    const r = analyse(...areas);
    expect(r.found).toEqual([]);
    expect(r.sets.flatMap((s) => s.adjusted)).toEqual([]);
    expectReadable(r);
  });

  it('gives nothing for an empty or fully transparent picture', () => {
    expect(logoColors(new Uint8ClampedArray())).toBeNull();
    expect(logoColors(picture(['#FF0000', 50, 0]))).toBeNull();
  });

  it('every hue, pale to deep, gives sets that pass every contrast check', () => {
    for (let h = 0; h < 360; h += 10)
      for (const s of [0.35, 0.7, 1])
        for (const l of [0.1, 0.25, 0.5, 0.75, 0.92])
          expectReadable(analyse([hsl(h, s, l), 90], [hsl(h + 150, s, l), 40]));
  });

  it('gives the same answer whatever the order of the pixels, and four colours at most', () => {
    const areas: Area[] = [0, 50, 110, 170, 230, 290].map((h) => [hsl(h, 0.9, 0.45), 100 + h]);
    const r = analyse(...areas);
    expect(r).toEqual(analyse(...[...areas].reverse()));
    expect(r.found).toHaveLength(4);
  });

  it('reads the largest picture the editor passes in well under a second', () => {
    // Every pixel different: the worst case for the grouping.
    const n = 160 * 160;
    const data = new Uint8ClampedArray(n * 4);
    for (let i = 0; i < n; i++)
      data.set([(i * 7919) % 256, (i * 104729) % 256, (i * 1299709) % 256, 255], i * 4);
    const start = performance.now();
    expectReadable(logoColors(data)!);
    expect(performance.now() - start).toBeLessThan(1000);
  });
});
