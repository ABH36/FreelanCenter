import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SAMPLE_TEXTS, parseSiteConfig, sampleSection } from '@platform/schema';
import { findBrandName } from './brands';
import { runPreflight } from './preflight';

const base = () => ({
  schemaVersion: '1.0',
  business: {
    name: 'Sharma Gym',
    category: 'gym',
    phone: '+919811111111',
    email: 'hi@sharma.test',
    address: { line1: '4 Palasia', city: 'Indore', state: 'Madhya Pradesh', postalCode: '452001' },
  },
  theme: {
    colors: {
      primary: '#E11D2E',
      secondary: '#111827',
      accent: '#FACC15',
      background: '#0B0B0F',
      surface: '#15151C',
      text: '#F9FAFB',
    },
    typography: { heading: 'Poppins', body: 'Inter', scale: 'comfortable' },
    radius: 'lg',
    spacing: 'regular',
    buttons: { style: 'solid', shape: 'pill', hover: 'lift' },
    motion: { preset: 'subtle', reducedMotionRespected: true },
  },
  pages: [
    {
      id: 'home',
      path: '/',
      title: 'Home',
      seo: { title: 'Sharma Gym', description: 'Gym in Indore' },
      sections: [
        {
          id: 'hero',
          type: 'hero',
          variant: 'centered',
          visible: true,
          props: { headline: 'Train with Sharma', primaryCta: { label: 'Call now', action: 'tel' } },
        },
      ],
    },
  ],
  navigation: { items: [{ label: 'Home', target: '/' }] },
  footer: { variant: 'simple', showPlatformBadge: true, floatingAction: 'none' },
  integrations: { analyticsId: null, metaPixelId: null, chatbot: { enabled: false } },
});

type Config = ReturnType<typeof base>;
const run = (config: Config, kind: 'staging' | 'live' = 'live', template?: unknown) =>
  runPreflight({ config, kind, ...(template ? { template } : {}) });
const rules = (r: ReturnType<typeof run>) => r.checks.map((c) => `${c.rule}:${c.level}`);
const hero = (c: Config) => c.pages[0]!.sections[0]! as { props: Record<string, unknown>; visible: boolean };

describe('runPreflight', () => {
  it('a clean site passes with no checks', () => {
    expect(run(base())).toEqual({ ok: true, checks: [] });
  });

  it('an invalid config is one blocking schema check', () => {
    const r = runPreflight({ config: { nope: true }, kind: 'staging' });
    expect(r.ok).toBe(false);
    expect(rules(r)).toEqual(['schema:blocking']);
  });

  it('demo contact details block Live and warn for Staging (decision 3), compared loosely', () => {
    const template = base();
    const site = base();
    site.business.phone = '919811111111'; // same digits, other spelling
    site.business.address.line1 = '7 Vijay Nagar';
    site.business.email = 'HI@Sharma.test';
    site.business.name = 'Another name';
    site.pages[0]!.seo = { title: 'Another name', description: 'Weights' } as never;
    const live = run(site, 'live', template);
    expect(live.ok).toBe(false);
    expect(live.checks[0]).toMatchObject({ rule: 'demo-contact', level: 'blocking' });
    expect(live.checks[0]!.message).toMatch(/sample phone number and e-mail address are/);
    const staging = run(site, 'staging', template);
    expect(staging.ok).toBe(true);
    expect(rules(staging)).toEqual(['demo-contact:warning']);
  });

  it('P3 S9d (DG-40): a page search title or description naming the demo business blocks Live and warns for Staging', () => {
    const template = base(); // its business is "Sharma Gym"
    const site = base();
    site.business.name = 'Verma Fitness';
    site.business.phone = '+919822222222';
    site.business.email = 'hi@verma.test';
    site.pages[0]!.seo = { title: 'SHARMA gym | Weights', description: 'Gym in Indore' } as never;
    const live = run(site, 'live', template);
    expect(live.ok).toBe(false);
    const check = live.checks.find((c) => c.rule === 'demo-seo');
    expect(check).toMatchObject({ level: 'blocking', where: 'Page settings' });
    expect(check!.message).toContain('"Home"');
    expect(check!.message).toContain('"Sharma Gym"');
    expect(run(site, 'staging', template).checks.find((c) => c.rule === 'demo-seo')?.level).toBe('warning');
    // Fixed texts, no template to compare with, or a business that kept the demo name: no check.
    site.pages[0]!.seo = { title: 'Verma Fitness | Weights', description: 'Gym in Indore' } as never;
    expect(run(site, 'live', template).checks.some((c) => c.rule === 'demo-seo')).toBe(false);
    site.pages[0]!.seo = { title: 'Sharma Gym', description: 'Gym in Indore' } as never;
    expect(run(site, 'live').checks.some((c) => c.rule === 'demo-seo')).toBe(false);
    expect(run(template, 'live', template).checks.some((c) => c.rule === 'demo-seo')).toBe(false);
  });

  it('a call button without a phone, a link to a missing page and a scroll to a hidden section are broken links', () => {
    const c = base();
    delete (c.business as { phone?: string }).phone;
    (c.pages[0]!.sections as unknown[]).push(
      {
        id: 'about',
        type: 'about',
        variant: 'text-only',
        visible: true,
        props: {
          heading: 'About',
          body: [{ type: 'link', text: 'Prices', href: '/prices' }],
        },
      },
      {
        id: 'banner',
        type: 'cta-banner',
        variant: 'solid',
        visible: true,
        props: { headline: 'Come in', cta: { label: 'See FAQ', action: 'scroll', target: '#faq' } },
      },
    );
    const r = run(c);
    expect(r.ok).toBe(false);
    expect(r.checks.filter((x) => x.rule === 'broken-link').map((x) => x.message)).toEqual([
      'The button "Call now" needs a phone number in Business details.',
      'The text link "Prices" goes to a page that does not exist.',
      'The button "See FAQ" goes to a section that does not exist or is hidden.',
    ]);
    expect(run(c, 'staging').ok).toBe(true);
  });

  // P4 S9: the check follows the renderer. It used to accept a phone number for a WhatsApp button, which the site then
  // left out without a word, and to refuse a call button that works with the WhatsApp number. The comparison with the
  // renderer itself is in apps/dashboard/lib/preflight-buttons.test.ts.
  it.each([
    ['no number', {}, []],
    ['phone only', { phone: '+919811111111' }, ['tel']],
    ['WhatsApp only', { whatsapp: '+919811111112' }, ['tel', 'whatsapp']],
    ['both', { phone: '+919811111111', whatsapp: '+919811111112' }, ['tel', 'whatsapp']],
  ])(
    'call and WhatsApp buttons are reported exactly when the site leaves them out: %s',
    (_name, numbers, works: readonly string[]) => {
      for (const action of ['whatsapp', 'tel'] as const) {
        const c = base();
        delete (c.business as { phone?: string }).phone;
        Object.assign(c.business, numbers);
        hero(c).props['primaryCta'] = { label: 'Contact', action };
        const shown = works.includes(action);
        expect(run(c).ok).toBe(shown);
      }
    },
  );

  it('P4 S9: the menu and floating WhatsApp buttons cannot be edited, so with a phone number they only warn', () => {
    const c = base();
    hero(c).props['primaryCta'] = { label: 'Mail us', action: 'mailto' };
    (c.navigation as { cta?: unknown }).cta = { label: 'Free trial', action: 'whatsapp' };
    c.footer.floatingAction = 'both';
    const r = run(c);
    expect(r.ok).toBe(true);
    expect(r.checks.map((x) => [x.level, x.where, x.message.split(',')[0]])).toEqual([
      ['warning', 'Navigation', 'The menu button "Free trial" is not shown'],
      ['warning', 'Footer', 'The floating WhatsApp button is not shown'],
    ]);
    (c.business as { whatsapp?: string }).whatsapp = '+919811111112';
    expect(run(c).checks).toEqual([]);
    // Neither number: nothing works, so Live waits as before.
    delete (c.business as { whatsapp?: string }).whatsapp;
    delete (c.business as { phone?: string }).phone;
    expect(rules(run(c)).filter((x) => x === 'broken-link:blocking')).toHaveLength(3);
  });

  it("P4 S9: the template's street address blocks Live and warns for Staging, however it is written", () => {
    const template = base();
    Object.assign(template.business, { name: 'Iron Demo', phone: '+919800000000', email: 'demo@demo.test' });
    template.business.address.line1 = '12 MG Road';
    const site = base();
    site.business.address.line1 = '12, M.G. Road';
    expect(run(site, 'live', template).ok).toBe(true); // another spelling of the letters is not guessed
    site.business.address.line1 = '12,  mg road ';
    const live = run(site, 'live', template);
    expect(rules(live)).toEqual(['demo-contact:blocking']);
    expect(live.checks[0]!.message).toMatch(/^The template's sample street address is still on the site/);
    expect(rules(run(site, 'staging', template))).toEqual(['demo-contact:warning']);
  });

  it('P4 S9: the new checks only warn, are capped like the others, and placeholder text stays one list', () => {
    const c = base();
    for (let i = 0; i < 12; i++)
      (c.pages[0]!.sections as unknown[]).push({
        id: `b${i}`,
        type: 'cta-banner',
        variant: 'solid',
        visible: true,
        props: {
          headline: `Call 98260 1234${i % 10} [your name ${i}]`,
          cta: { label: 'Call', action: 'tel' },
        },
      });
    (c.business as { address?: unknown }).address = undefined;
    const r = run(c);
    expect(r.ok).toBe(true);
    expect(rules(r)).toContain('business-details:warning');
    expect(r.checks.filter((x) => x.rule === 'other-phone')).toHaveLength(9);
    expect(r.checks.filter((x) => x.rule === 'placeholder-text')).toHaveLength(9);
  });

  it('a contact form warns that messages are not delivered yet (decision 2); the details variant does not', () => {
    const c = base();
    (c.pages[0]!.sections as unknown[]).push({
      id: 'contact',
      type: 'contact',
      variant: 'form-only',
      visible: true,
      props: { fields: ['name', 'phone', 'message'] },
    });
    const r = run(c);
    expect(r.ok).toBe(true);
    expect(rules(r)).toEqual(['form-destination:warning']);
    // P4 S9 production check: only the ways to reach the business that this site has.
    const said = () => run(c).checks.find((x) => x.rule === 'form-destination')!.message;
    expect(said()).toMatch(/Visitors can still call\.$/);
    (c.business as { whatsapp?: string }).whatsapp = '+919811111112';
    expect(said()).toMatch(/Visitors can still call or message on WhatsApp\.$/);
    const { phone } = c.business;
    delete (c.business as { whatsapp?: string }).whatsapp;
    delete (c.business as { phone?: string }).phone;
    expect(said()).toMatch(/later update\)\.$/);
    c.business.phone = phone;
    (c.pages[0]!.sections[1] as { variant: string }).variant = 'details';
    expect(run(c).checks).toEqual([]);
  });

  it('placeholder text, weak alt text, long words, missing SEO and contrast are warnings', () => {
    const c = base();
    const sample = SAMPLE_TEXTS[0]!;
    hero(c).props['headline'] = sample;
    hero(c).props['subheadline'] = 'Supercalifragilisticexpialidociousness everywhere';
    hero(c).props['image'] = { assetId: 'a1', alt: 'IMG_2041.jpg' };
    c.pages[0]!.seo = { title: 'Sharma Gym' } as never;
    c.theme.colors.text = '#222222';
    const r = run(c);
    expect(r.ok).toBe(true);
    expect(rules(r).sort()).toEqual(
      [
        'alt-text:warning',
        'contrast:warning',
        'mobile-overflow:warning',
        'placeholder-text:warning',
        'seo:warning',
      ].sort(),
    );
    expect(r.checks.find((x) => x.rule === 'seo')!.message).toMatch(/no search description/);
    expect(r.checks.find((x) => x.rule === 'placeholder-text')!.where).toBe('Home > Hero');
  });

  it('P4 S9: the label "Years of experience" is a leftover only while its figure is the sample too', () => {
    const c = base();
    const stats = { ...sampleSection('stats', 'row', 'stats') } as { props: { items: { value: string }[] } };
    (c.pages[0]!.sections as unknown[]).push(stats);
    expect(rules(run(c))).toEqual(['placeholder-text:warning']);
    stats.props.items[0]!.value = '11';
    expect(rules(run(c))).toEqual([]);
  });

  it('DG-49: a site category other than the project says is a warning, on Live too', () => {
    const category = (projectCategory?: string | null) =>
      runPreflight({
        config: base(),
        kind: 'live',
        ...(projectCategory === undefined ? {} : { projectCategory }),
      });
    const r = category('wedding_event');
    expect(r.ok).toBe(true);
    expect(rules(r)).toEqual(['category:warning']);
    expect(r.checks[0]!.message).toContain('set to "Gym", but the project is "Wedding / event"');
    for (const same of ['gym', null, undefined]) expect(category(same).checks).toEqual([]);
    const c = base();
    c.business.category = 'real-estate';
    expect(runPreflight({ config: c, kind: 'live', projectCategory: 'real_estate' }).checks).toEqual([]);
  });

  it('hidden sections are not checked; a home page with nothing visible warns', () => {
    const c = base();
    hero(c).props['headline'] = SAMPLE_TEXTS[0]!;
    hero(c).visible = false;
    const r = run(c);
    expect(rules(r)).toEqual(['empty-page:warning']);
  });

  it('caps each rule at 8 and summarises the rest; blocking checks come first', () => {
    const c = base();
    const sections = c.pages[0]!.sections as unknown[];
    for (let i = 0; i < 12; i++) {
      sections.push({
        id: `b${i}`,
        type: 'cta-banner',
        variant: 'solid',
        visible: true,
        props: { headline: `Offer ${i}`, cta: { label: `Go ${i}`, action: 'link', target: `/missing-${i}` } },
      });
    }
    hero(c).props['headline'] = SAMPLE_TEXTS[0]!;
    const r = run(c);
    const broken = r.checks.filter((x) => x.rule === 'broken-link');
    expect(broken).toHaveLength(9);
    expect(broken[8]!.message).toBe('And 4 more like this.');
    expect(r.checks[0]!.level).toBe('blocking');
    expect(r.checks[r.checks.length - 1]!.level).toBe('warning');
  });

  it('P3 S10b (FR-ABU-02): a bank, payment or government brand blocks Live and warns for Staging; a review clears it', () => {
    const c = base();
    c.business.name = 'SBI Net-Banking Help';
    expect(rules(run(c))).toContain('brand-name:blocking');
    expect(rules(run(c, 'staging'))).toContain('brand-name:warning');
    expect(runPreflight({ config: c, kind: 'live', brandReview: 'cleared' }).ok).toBe(true);
    // P3 S10c: the text says where the review stands; only a clearance lets the name through.
    const say = (brandReview: 'none' | 'pending' | 'held') =>
      runPreflight({ config: c, kind: 'live', brandReview }).checks.find((x) => x.rule === 'brand-name')!;
    expect(say('none').message).toContain('use "Send for review"');
    expect(say('pending')).toMatchObject({ level: 'blocking' });
    expect(say('pending').message).toContain('sent to the platform team for review');
    expect(say('held').message).toContain('did not clear it');
    // The address label is read too; the shared domain is not.
    const d = base();
    const byHost = runPreflight({ config: d, kind: 'live', hostnames: ['paytm-kyc.sites.example'] });
    expect(byHost.checks.find((x) => x.rule === 'brand-name')?.message).toContain('"PAYTM"');
    expect(runPreflight({ config: d, kind: 'live', hostnames: ['sharma-gym.upi.example'] }).ok).toBe(true);
  });
});

describe('findBrandName', () => {
  it('matches whole words, case and punctuation ignored, and leaves everyday names alone', () => {
    expect(findBrandName(['State-Bank of India branch'])).toBe('state bank of india');
    expect(findBrandName(['HDFC'])).toBe('hdfc');
    expect(findBrandName([null, undefined, 'Pay via UPI'])).toBe('upi');
    for (const name of [
      'Sbinder Fitness',
      'Upiter Cafe',
      'Bhim Sweets',
      'Licious Meats',
      'Axis Dance Studio',
      'Apple Bakery',
    ])
      expect(findBrandName([name])).toBeNull();
  });
});

// DG-48 (usability test 2026-12-25): made-up testimonials and team members block Live, warn on Staging.
describe('demo-people', () => {
  const withPeople = (quote: string, name: string, visible = true) => {
    const c = base();
    (c.pages[0]!.sections as unknown[]).push(
      {
        id: 'quotes',
        type: 'testimonials',
        variant: 'cards',
        visible,
        props: { items: [{ quote, author: 'Asha' }] },
      },
      {
        id: 'people',
        type: 'team',
        variant: 'cards',
        visible,
        props: { members: [{ name, role: 'Coach' }] },
      },
    );
    return c;
  };
  const template = {
    ...withPeople('Best gym in town, I lost 8 kg.', 'Vikram Rao'),
    business: {
      ...base().business,
      name: 'Iron Demo',
      phone: '+919800000000',
      email: 'demo@demo.test',
      address: { line1: '1 Demo Street', city: 'Bhopal' },
    },
  };

  it("the template's testimonials and team members block Live and warn on Staging", () => {
    const draft = withPeople('Best gym in town, I lost 8 kg.', 'Vikram Rao');
    const live = run(draft, 'live', template);
    expect(live.ok).toBe(false);
    expect(rules(live)).toEqual(['demo-people:blocking', 'demo-people:blocking']);
    expect(live.checks[0]!.message).toBe(
      "A sample testimonial is still on the site. They are made up: replace it with real customers' words (with their permission), or hide the section.",
    );
    expect(live.checks.map((c) => c.where)).toEqual(['Home > Testimonials', 'Home > Team']);
    expect(rules(run(draft, 'staging', template))).toEqual(['demo-people:warning', 'demo-people:warning']);
  });

  it('the "Add section" samples count as made up too, reported once (not also as placeholder text)', () => {
    const quote = SAMPLE_TEXTS.find((t) => t.length > 40)!;
    const r = run(withPeople(quote, 'Real Person'), 'live');
    expect(rules(r)).toEqual(['demo-people:blocking']);
  });

  it('real people, a changed quote (any case or spacing kept apart) and hidden sections pass', () => {
    expect(run(withPeople('Great coaches and clean equipment.', 'Neha Jain'), 'live', template).ok).toBe(
      true,
    );
    expect(run(withPeople('Best gym in town, I lost 8 kg.', 'Vikram Rao', false), 'live', template).ok).toBe(
      true,
    );
    expect(
      rules(run(withPeople('  BEST GYM IN TOWN, I LOST 8 KG. ', 'Neha Jain'), 'live', template)),
    ).toEqual(['demo-people:blocking']);
  });
});

// DG-48: the three built-in templates as seeded (the content the usability test published to Live).
describe('demo-people on the built-in templates', () => {
  const seed = JSON.parse(
    readFileSync(new URL('../../templates/seed/builtin-templates.json', import.meta.url), 'utf8'),
  ) as { templates: { slug: string; config: unknown }[] };

  it.each(seed.templates.map((t) => [t.slug, t.config] as const))(
    '%s: a fresh draft names every visible testimonials and team section on Live',
    (_slug, config) => {
      const parsed = parseSiteConfig(config);
      if (!parsed.ok) throw new Error('seed template invalid');
      const expected = parsed.config.pages.flatMap((p) =>
        p.sections
          .filter((s) => s.visible && (s.type === 'testimonials' || s.type === 'team'))
          .map((s) => `${p.title} > ${s.type === 'team' ? 'Team' : 'Testimonials'}`),
      );
      const live = runPreflight({ config, kind: 'live', template: config });
      expect(live.checks.filter((c) => c.rule === 'demo-people').map((c) => c.where)).toEqual(expected);
      expect(live.checks.filter((c) => c.rule === 'demo-people').every((c) => c.level === 'blocking')).toBe(
        true,
      );
    },
  );
});

// DG-62 (production check of the salon template 2026-12-29): made-up figures and prices went unnoticed.
describe('demo-figures', () => {
  type Pair = readonly [name: string, amount: string];
  const site = (
    figures: readonly Pair[],
    prices: readonly Pair[] = [],
    from: readonly (readonly [string, string?])[] = [],
    visible = true,
  ) => {
    const c = base();
    const add = (id: string, type: string, variant: string, props: unknown) =>
      (c.pages[0]!.sections as unknown[]).push({ id, type, variant, visible, props });
    if (figures.length)
      add('stats', 'stats', 'row', { items: figures.map(([label, value]) => ({ label, value })) });
    if (prices.length)
      add('prices', 'pricing', 'table', {
        tiers: prices.map(([name, price]) => ({ name, price, features: [] })),
      });
    if (from.length)
      add('services', 'services', 'list', {
        items: from.map(([title, price]) => ({ title, ...(price ? { price } : {}) })),
      });
    return c;
  };
  const FIGURES: Pair[] = [
    ['Years in the city', '12+'],
    ['Members trained', '1,500+'],
    ['Average rating', '4.9'],
  ];
  const PRICES: Pair[] = [
    ["Men's haircut", '₹300'],
    ['Hair spa', 'From ₹800'],
    ['Root touch-up', '₹1,200'],
    ['Beard trim', '₹150'],
  ];
  const demoOf = (c: Config) => ({
    ...c,
    business: {
      name: 'Demo Salon',
      category: 'salon',
      phone: '+911234567890',
      address: { line1: '14 Garden Lane', city: 'Pune' },
    },
  });
  const template = demoOf(site(FIGURES, PRICES, [['Cut', 'From ₹300'], ['Colour', 'From ₹1,200'], ['Talk']]));
  const found = (c: Config, kind: 'staging' | 'live' = 'live') =>
    run(c, kind, template)
      .checks.filter((x) => x.rule === 'demo-figures')
      .map((x) => [x.level, x.where, x.message]);

  it('an untouched list blocks Live and warns for Staging', () => {
    const draft = site(FIGURES, PRICES);
    const figures =
      "3 sample figures are still on the site. They are made up: replace them with the business's real figures, or hide the section.";
    const prices =
      "4 sample prices are still on the site. They are made up: replace them with the business's real prices, or hide the section.";
    expect(run(draft, 'live', template).ok).toBe(false);
    expect(found(draft)).toEqual([
      ['blocking', 'Home > Stats', figures],
      ['blocking', 'Home > Pricing', prices],
    ]);
    expect(run(draft, 'staging', template).ok).toBe(true);
    expect(found(draft, 'staging').map(([level]) => level)).toEqual(['warning', 'warning']);
  });

  it('single entries that equal the template only warn: they may be right', () => {
    const one = site(
      [],
      [["Men's haircut", 'Rs. 300/-'], ...PRICES.slice(1).map(([n]) => [n, '₹999'] as const)],
    );
    expect(run(one, 'live', template).ok).toBe(true);
    expect(found(one)).toEqual([
      [
        'warning',
        'Home > Pricing',
        "One price is the same as in the template. Put in the business's own, or leave it if it is right.",
      ],
    ]);
    expect(found(site([FIGURES[0]!, FIGURES[1]!, ['Average rating', '4.2']]))).toEqual([
      [
        'warning',
        'Home > Stats',
        "2 figures are the same as in the template. Put in the business's own, or leave them if they are right.",
      ],
    ]);
  });

  it('a short list never blocks, also when all of it is the template', () => {
    expect(found(site([], [], [['Cut', 'From ₹300'], ['Colour', 'From ₹1,200'], ['Talk']]))).toEqual([
      ['warning', 'Home > Services', expect.stringMatching(/^2 prices are the same/)],
    ]);
  });

  it('a list with other names but the same amounts in the same order is still the sample', () => {
    const names = ['पुरुष हेयरकट', 'हेयर स्पा', 'रूट टच-अप', 'दाढ़ी ट्रिम'];
    const translated = PRICES.map(([, price], i) => [names[i]!, price] as const);
    expect(found(site([], translated)).map(([level]) => level)).toEqual(['blocking']);
  });

  it('DG-64: amounts of the same section that are left in a renamed list warn, and never block', () => {
    const message = (n: number) =>
      `${n} prices are the same as in the template. Put in the business's own, or leave them if they are right.`;
    const renamed = PRICES.map(([, price], i) => [`Package ${i + 1}`, price] as const);
    // One price changed, one entry deleted, another order: the rest is still named.
    const oneChanged = renamed.map(([n, p], i) => [n, i ? p : '₹350'] as const);
    expect(found(site([], oneChanged))).toEqual([['warning', 'Home > Pricing', message(3)]]);
    expect(found(site([], renamed.slice(1)))).toEqual([['warning', 'Home > Pricing', message(3)]]);
    expect(found(site([], [...renamed].reverse()))).toEqual([['warning', 'Home > Pricing', message(4)]]);
    expect(run(site([], [...renamed].reverse()), 'live', template).ok).toBe(true);
    // Only the section's own amounts count: "From ₹800" is a price of the template's price list, not of its services.
    const elsewhere = site([], [], [['Head massage', PRICES[1]![1]]]);
    expect(found(elsewhere)).toEqual([]);
  });

  it('entries deleted from the list do not hide the rest', () => {
    expect(found(site([], PRICES.slice(1))).map(([level]) => level)).toEqual(['blocking']);
  });

  it("the business's own amounts, hidden sections and a site without a template pass", () => {
    expect(found(site([['Years in the city', '3']], [["Men's haircut", '₹250']]))).toEqual([]);
    expect(found(site(FIGURES, PRICES, [], false))).toEqual([]);
    expect(rules(run(site(FIGURES, PRICES)))).toEqual([]);
  });
});

describe('demo-figures on the built-in templates', () => {
  const seed = JSON.parse(
    readFileSync(new URL('../../templates/seed/builtin-templates.json', import.meta.url), 'utf8'),
  ) as { templates: { slug: string; config: unknown }[] };
  const expected: Record<string, string[]> = {
    'gym-bold': ['Home > Stats', 'Home > Pricing'],
    'taxi-quick': ['Home > Stats', 'Rates > Pricing'],
    'wedding-royal': ['Home > Stats'],
    'salon-glow': [
      'Home > Stats',
      'Home > Services',
      'Home > Pricing',
      // DG-64: three price lists on one page, each with its own name.
      'Services and prices > Pricing (Services and prices)',
      'Services and prices > Pricing (Skin and nails)',
      'Services and prices > Pricing (Make-up)',
    ],
  };

  it.each(seed.templates.map((t) => [t.slug, t.config] as const))(
    '%s: a fresh draft names every list of figures and prices, and Live waits',
    (slug, config) => {
      const live = runPreflight({ config, kind: 'live', template: config });
      const checks = live.checks.filter((c) => c.rule === 'demo-figures');
      expect(checks.map((c) => c.where)).toEqual(expected[slug]);
      expect(checks.every((c) => c.level === 'blocking')).toBe(true);
    },
  );
});
