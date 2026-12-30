import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SAMPLE_TEXTS, parseSiteConfig } from '@platform/schema';
import { runPreflight } from './preflight';
import {
  checkSite,
  findClaim,
  findNameVariant,
  findPhones,
  findPinCodes,
  findUnfinishedText,
  linkedPhone,
  oneLetterOff,
} from './site-checks';

const seed = JSON.parse(
  readFileSync(new URL('../../templates/seed/builtin-templates.json', import.meta.url), 'utf8'),
) as { templates: { slug: string; config: Record<string, unknown> }[] };

type Section = { type: string; variant: string; props: unknown; visible?: boolean };
const site = (
  sections: Section[],
  business: Record<string, unknown> = {},
  more: Record<string, unknown> = {},
) => {
  const parsed = parseSiteConfig({
    ...seed.templates[0]!.config,
    business: {
      name: 'Sharma Fitness',
      category: 'gym',
      phone: '+919811111111',
      whatsapp: '+919811111112',
      address: { line1: '4 Palasia', city: 'Indore', state: 'Madhya Pradesh', postalCode: '452001' },
      ...business,
    },
    pages: [
      {
        id: 'home',
        path: '/',
        title: 'Home',
        sections: sections.map((s, i) => ({ id: `s${i}`, visible: true, ...s })),
      },
    ],
    navigation: { items: [] },
    ...more,
  });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed));
  return parsed.config;
};
const check = (config: ReturnType<typeof site>, demoName: string | null = null) =>
  checkSite(config, {
    demoName,
    reported: (t) => SAMPLE_TEXTS.includes(t),
    placeOf: (p, s) => `${p.title} > ${s.type}`,
  });
const about = (text: string, extra: object[] = []): Section => ({
  type: 'about',
  variant: 'text-only',
  props: { heading: 'About', body: [{ type: 'text', text }, ...extra] },
});
const found = (config: ReturnType<typeof site>, demoName?: string) =>
  check(config, demoName ?? null).map((f) => `${f.rule} @ ${f.where}`);

describe('findPhones', () => {
  it.each([
    ['Call 9826012345 now', ['9826012345']],
    ['Call 98260 12345, or 98260-12346', ['98260 12345', '98260-12346']],
    ['+91 98260 12345', ['+91 98260 12345']],
    ['+91-982-601-2345.', ['+91-982-601-2345']],
    ['09826012345', ['09826012345']],
    ['919826012345', ['919826012345']],
    ['Office: 0731-2345678', ['0731-2345678']],
    ['Office: (0731) 234 5678', ['(0731) 234 5678']],
    ['London +44 20 7946 0958', ['+44 20 7946 0958']],
    ['फ़ोन ९८२६० १२३४५', ['98260 12345']],
    ['98260 12345 98260 12346', ['98260 12345', '98260 12346']],
  ])('%s', (text, expected) => expect(findPhones(text)).toEqual(expected));

  it.each([
    'Open 24x7, 365 days',
    'Since 1998, 2019-2024',
    'Rs 60000-75000 a month',
    '60000-75000',
    '₹ 9826012345',
    'Total rupees 9826012345',
    '9,82,60,12,345',
    'Order AB9826012345',
    'GSTIN 23ABCDE1234F1Z5',
    'Account 98260123451234',
    'Card 9826 0123 4512 3456',
    'Plans 1999 2999 4999',
    '05:30 to 22:00',
    'Indore 452001',
    '12000 km in 2024',
  ])('is not a phone number: %s', (text) => expect(findPhones(text)).toEqual([]));

  it('reads tel: and WhatsApp links, and no other address', () => {
    expect(linkedPhone('tel:+919826012345')).toBe('+919826012345');
    expect(linkedPhone('https://wa.me/919826012345?text=Hi')).toBe('+919826012345');
    expect(linkedPhone('https://api.whatsapp.com/send?text=a&phone=919826012345')).toBe('+919826012345');
    expect(linkedPhone('https://example.com/919826012345')).toBeNull();
    expect(linkedPhone('/contact')).toBeNull();
  });
});

describe('findNameVariant', () => {
  it.each([
    ['Welcome to SharmaFitness', 'SharmaFitness'],
    ['Welcome to Sharma Fitnes!', 'Sharma Fitnes'],
    ['Shrama Fitness in Indore', 'Shrama Fitness'],
    ['SHARMA FITTNESS', 'SHARMA FITTNESS'],
    ['Sharma Fit Ness', 'Sharma Fit Ness'],
  ])('%s', (text, expected) => expect(findNameVariant(text, 'Sharma Fitness')).toBe(expected));

  it.each([
    'Sharma Fitness, Indore',
    'SHARMA FITNESS',
    'Sharma-Fitness', // only the punctuation differs
    "Sharma Fitness's coaches",
    'At Sharma Fitness A coach helps',
    'Write to hello@sharmafitness.com or see www.sharmafitness.com',
    'Follow @SharmaFitness',
    'Sharma',
    'our fitness plans',
  ])('is fine: %s', (text) => expect(findNameVariant(text, 'Sharma Fitness')).toBeNull());

  it('leaves short names, plurals, other numbers and everyday lower-case words alone', () => {
    expect(findNameVariant('Fit Zome', 'Fit Zone')).toBeNull();
    expect(findNameVariant('City Cabs', 'City Cab')).toBeNull();
    expect(findNameVariant('Studio Star 12', 'Studio Star 11')).toBeNull();
    expect(findNameVariant('an everyday cafe', 'Every Day Cafe')).toBeNull();
    expect(findNameVariant('शर्मा फिटनेस', 'शर्मा फिटनेस')).toBeNull();
    expect(findNameVariant('शर्मा फिटनैस', 'शर्मा फिटनेस')).toBe('शर्मा फिटनैस');
  });

  it('oneLetterOff: added, missing, changed, swapped; not equal and not two', () => {
    for (const b of ['abcde', 'abd', 'abxd', 'acbd']) expect(oneLetterOff('abcd', b)).toBe(true);
    for (const b of ['abcd', 'abcdef', 'xbcx', 'dcba']) expect(oneLetterOff('abcd', b)).toBe(false);
  });
});

describe('findPinCodes', () => {
  const places = ['Indore', 'Madhya Pradesh'];
  it.each([
    ['PIN 452010', ['452010']],
    ['Pin code: 452 010', ['452010']],
    ['Vijay Nagar, Indore - 452010', ['452010']],
    ['Madhya Pradesh 452010', ['452010']],
    ['पिन कोड: ४५२०१०', ['452010']],
  ])('%s', (text, expected) => expect(findPinCodes(text, places)).toEqual(expected));
  it.each([
    '150000 happy customers',
    'Indore ₹150000',
    'Indore 1500000',
    'Shopping 452010',
    'Indore since 1998',
  ])('is not a PIN code: %s', (text) => expect(findPinCodes(text, places)).toEqual([]));
});

describe('wording', () => {
  it.each([
    'Lorem ipsum dolor',
    'Hello [your name]',
    'Visit us at [Address]',
    'Dear {{name}}',
    'Call XXXX',
    'Add text here',
    'Your business name',
    'यहाँ लिखें',
  ])('unfinished: %s', (text) => expect(findUnfinishedText(text)).not.toBeNull());
  it.each([
    'Sizes up to XXXL',
    'We print your business name on shirts',
    'Rated [4.8]',
    'Leave your phone number',
  ])('finished: %s', (text) => expect(findUnfinishedText(text)).toBeNull());

  it.each([
    '100% guaranteed results',
    'Weight loss guaranteed',
    'Guaranteed placement',
    'No. 1 gym in Indore',
    'Number one salon',
    "India's best coaching",
    'The #1 taxi',
    'Sabse sasta aur accha',
    'Permanent cure for back pain',
    'Without any side effects',
    'Pakka ilaaj',
    'Bimari jad se khatam',
    'Lose 10 kg in a month',
    'सबसे अच्छा जिम',
    'नंबर १ जिम',
    '१००% गारंटी',
    'पक्का इलाज',
    'जड़ से खत्म',
  ])('claim: %s', (text) => expect(findClaim(text)).not.toBeNull());
  it.each([
    'Shop No. 1, MG Road',
    'Shop No. 1 near the temple',
    'दुकान नं. 1 के पास',
    'Batch no. 1 at 6 am',
    'No. 10 bus stop',
    '100% cotton',
    '100% pure veg',
    'Money-back guarantee',
    'We do our best',
    'Our best coaches',
    'Ham sabse milte hain',
    'Open 1 pm',
    'Skin care treatment',
  ])('no claim: %s', (text) => expect(findClaim(text)).toBeNull());

  // One "About" text can hold 60 parts of 600 characters. A member could otherwise keep the server busy with one.
  it('the longest hostile text does not make the checks slow', () => {
    const long = 'Ab '.repeat(39).trim();
    for (const unit of [
      'A',
      '9 ',
      '+9',
      '{{',
      '0731 ',
      '[your ',
      'a.',
      '@a',
      'Ab ',
      'no. ',
      '   x',
      'Indore ',
    ]) {
      const text = unit.repeat(36_000 / unit.length);
      const start = performance.now();
      findPhones(text);
      findPinCodes(text, ['Indore']);
      findNameVariant(text, long);
      findNameVariant(text, 'Sharma Fitness');
      findClaim(text);
      findUnfinishedText(text);
      expect(performance.now() - start, unit).toBeLessThan(1_000);
    }
  });
});

describe('checkSite', () => {
  it('own numbers in any spelling, own name and own PIN code are fine', () => {
    const text =
      'Sharma Fitness, 4 Palasia, Indore 452001. Call 98111 11111 or 098111-11112, WhatsApp +91 98111 11112.';
    expect(found(site([about(text)]))).toEqual([]);
  });

  it('names another number, PIN code and name once per section, with the place', () => {
    const config = site([
      about('Call 98260 12345. SharmaFitness, Indore 452010. Again: 9826012345.', [
        { type: 'link', text: 'WhatsApp', href: 'https://wa.me/919826012399' },
      ]),
    ]);
    const r = check(config);
    expect(r.map((f) => f.rule)).toEqual(['other-phone', 'other-phone', 'other-name', 'other-address']);
    expect(r[0]).toMatchObject({ where: 'Home > about' });
    expect(r[0]!.message).toContain('The text shows the number 98260 12345');
    expect(r[1]!.message).toContain('A link opens the number +919826012399');
    expect(r[2]!.message).toContain('"SharmaFitness"');
    expect(r[3]!.message).toContain('452010, but Business details say 452001');
  });

  it('a number split by bold text is one number', () => {
    const config = site([about('Call 98260 ', [{ type: 'text', text: '12345', bold: true }])]);
    expect(found(config)).toEqual(['other-phone @ Home > about']);
  });

  it('reads the tagline, the menu, search texts and buttons; hidden sections and button targets not in use are skipped', () => {
    const config = site(
      [
        { ...about('Call 98260 12345'), visible: false },
        {
          type: 'cta-banner',
          variant: 'solid',
          props: {
            headline: 'Come in',
            cta: { label: 'Call us', action: 'tel', target: 'tel:+919826012345' },
          },
        },
      ],
      { tagline: 'Call 98260 00011' },
      { navigation: { items: [{ label: 'Call', target: 'tel:+919826000012' }] } },
    );
    config.pages[0]!.seo = { title: 'Gym 98260 00013', noindex: false };
    expect(found(config)).toEqual([
      'other-phone @ Business details',
      'other-phone @ Home > Page settings',
      'other-phone @ Navigation',
    ]);
  });

  it("the template's sample name in a text; search texts are left to demo-seo; a longer own name is fine", () => {
    const config = site([about('Iron Pulse Fitness opened in 2015.')]);
    config.pages[0]!.seo = { title: 'Iron Pulse Fitness', noindex: false };
    expect(found(config, 'Iron Pulse Fitness')).toEqual(['other-name @ Home > about']);
    const own = site([about('Iron Pulse Fitness opened in 2015.')], { name: 'Iron Pulse Fitness Indore' });
    expect(found(own, 'Iron Pulse Fitness')).toEqual([]);
    expect(found(site([about('A place for you')]), 'Ace')).toEqual([]);
  });

  it("people's names and customers' words are not judged", () => {
    const config = site([
      { type: 'team', variant: 'cards', props: { members: [{ name: 'Sharma Fitnes', role: 'Coach' }] } },
      {
        type: 'testimonials',
        variant: 'cards',
        props: { items: [{ quote: 'No. 1 gym, sabse accha', author: 'Sharma Fitnes' }] },
      },
    ]);
    expect(found(config)).toEqual([]);
  });

  it('missing phone and address; no PIN code to compare with', () => {
    const config = site([about('Indore 452010')], { phone: '', address: { city: 'Indore' } });
    expect(found(config)).toEqual([
      'business-details @ Business details',
      'business-details @ Business details',
    ]);
  });

  it('headline length: 60 characters in the hero, 80 in a banner, emoji and Hindi counted as shown', () => {
    const hero = (headline: string): Section => ({ type: 'hero', variant: 'centered', props: { headline } });
    const banner = (headline: string): Section => ({
      type: 'cta-banner',
      variant: 'solid',
      props: { headline, cta: { label: 'Call', action: 'tel' } },
    });
    expect(found(site([hero('a'.repeat(60)), banner('b'.repeat(80))]))).toEqual([]);
    expect(found(site([hero('💪'.repeat(60))]))).toEqual([]);
    expect(found(site([hero('a'.repeat(61)), banner('b'.repeat(81))]))).toEqual([
      'headline-length @ Home > hero',
      'headline-length @ Home > cta-banner',
    ]);
  });

  it('an "Add section" sample is reported by the existing check only', () => {
    for (const text of SAMPLE_TEXTS) expect(found(site([about(text)]))).toEqual([]);
  });
});

describe('the built-in templates', () => {
  it.each(seed.templates.map((t) => [t.slug, t.config] as const))(
    '%s: filled in with real details, the new checks stay silent',
    (_slug, config) => {
      const filled = structuredClone(config) as { business: Record<string, unknown> };
      Object.assign(filled.business, {
        name: 'Verma Services Indore',
        phone: '+919877776666',
        whatsapp: '+919877776667',
        email: 'hi@verma.test',
        address: { line1: '4 Palasia', city: 'Indore', state: 'Madhya Pradesh', postalCode: '452001' },
      });
      const r = runPreflight({ config: filled, kind: 'live', template: config });
      const old = [
        'demo-seo',
        'demo-people',
        'demo-figures',
        'form-destination',
        'alt-text',
        'contrast',
        'seo',
      ];
      expect(r.checks.filter((c) => !old.includes(c.rule))).toEqual([]);
      const untouched = runPreflight({ config, kind: 'live', template: config });
      expect(untouched.checks.find((c) => c.rule === 'demo-contact')?.message).toContain('street address');
    },
  );
});
