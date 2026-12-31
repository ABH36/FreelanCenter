import { describe, expect, it } from 'vitest';
import { sectionName, sectionTypeName } from './section-name';

const s = (id: string, type: string, heading?: string) => ({
  id,
  type,
  props: heading === undefined ? {} : { heading },
});
const names = (...sections: ReturnType<typeof s>[]) => sections.map((x) => sectionName(x, sections));

describe('sectionName (DG-64)', () => {
  it('is the kind alone while the page has one section of it', () => {
    expect(names(s('a', 'hero', 'Welcome'), s('b', 'pricing', 'Our plans'), s('c', 'cta-banner'))).toEqual([
      'Hero',
      'Pricing',
      'Call-to-action banner',
    ]);
  });

  it('adds the heading when a kind repeats', () => {
    expect(names(s('a', 'pricing', 'Hair'), s('b', 'faq'), s('c', 'pricing', ' Skin  and nails '))).toEqual([
      'Pricing (Hair)',
      'Faq',
      'Pricing (Skin and nails)',
    ]);
  });

  it('counts when the heading is missing or not the only one', () => {
    expect(names(s('a', 'pricing', 'Hair'), s('b', 'pricing', 'hair'), s('c', 'pricing', 'Nails'))).toEqual([
      'Pricing 1',
      'Pricing 2',
      'Pricing (Nails)',
    ]);
    expect(names(s('a', 'stats'), s('b', 'stats', '  '), s('c', 'stats', 'So far'))).toEqual([
      'Stats 1',
      'Stats 2',
      'Stats (So far)',
    ]);
  });

  it('cuts a long heading, also in Hindi, and never gives two sections one name', () => {
    const long = 'हमारी सेवाएँ और दाम '.repeat(6);
    const [first, second] = names(s('a', 'pricing', `${long} 1`), s('b', 'pricing', `${long} 2`));
    expect([first, second]).toEqual(['Pricing 1', 'Pricing 2']);
    const [cut] = names(s('a', 'pricing', 'x'.repeat(60)), s('b', 'pricing'));
    expect(cut).toBe(`Pricing (${'x'.repeat(39)}…)`);
  });

  it('names a kind', () => {
    expect(sectionTypeName('cta-banner')).toBe('Call-to-action banner');
    expect(sectionTypeName('faq')).toBe('Faq');
  });
});
