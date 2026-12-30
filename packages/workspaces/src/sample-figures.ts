/**
 * DG-62: a template's made-up figures ("400+ Brides made ready") and prices that are still on the site. Pure, called by
 * `runPreflight`.
 *
 * An entry counts as the sample when its name and its amount are both the template's. A list whose amounts are all the
 * template's, in the same order, counts as a whole even when the names were rewritten (a price list translated to
 * Hindi). Only an untouched list blocks Live: one price that equals the template's may well be the real one.
 */
import type { SiteConfig } from '@platform/schema';

type Section = SiteConfig['pages'][number]['sections'][number];

/** Fewer entries than this can be the same by chance. */
const WHOLE_LIST = 3;

export interface SampleFigures {
  kind: 'figure' | 'price';
  /** Entries that are still the template's. */
  left: number;
  /** Nothing in the list was changed. */
  untouched: boolean;
}

interface Entry {
  name: string;
  amount: string;
}

const name = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
/** "₹1,500", "Rs. 1500" and "1500/-" are one price. */
const amount = (s: string) => s.toLowerCase().replace(/₹|\brs\.?|\binr\b|\/-|[\s,]/g, '');

function entries(section: Section): Entry[] {
  const of = (n: string, a: string): Entry => ({ name: name(n), amount: amount(a) });
  switch (section.type) {
    case 'stats':
      return section.props.items.map((i) => of(i.label, i.value));
    case 'pricing':
      return section.props.tiers.map((t) => of(t.name, t.price));
    case 'services':
      return section.props.items.flatMap((i) => (i.price ? [of(i.title, i.price)] : []));
    default:
      return [];
  }
}

const pair = (e: Entry) => `${e.name}\n${e.amount}`;
const amounts = (list: Entry[]) => list.map((e) => e.amount).join('\n');

/** Looks at one section of the site; build it once per template. */
export function sampleFigureFinder(template: SiteConfig): (section: Section) => SampleFigures | null {
  const pairs = { figure: new Set<string>(), price: new Set<string>() };
  const lists = { figure: new Set<string>(), price: new Set<string>() };
  const kindOf = (section: Section) => (section.type === 'stats' ? 'figure' : 'price');
  for (const page of template.pages)
    for (const section of page.sections) {
      const list = entries(section);
      for (const e of list) pairs[kindOf(section)].add(pair(e));
      if (list.length >= WHOLE_LIST) lists[kindOf(section)].add(amounts(list));
    }
  return (section) => {
    const list = entries(section);
    const kind = kindOf(section);
    const left = lists[kind].has(amounts(list))
      ? list.length
      : list.filter((e) => pairs[kind].has(pair(e))).length;
    return left ? { kind, left, untouched: left === list.length && left >= WHOLE_LIST } : null;
  };
}
