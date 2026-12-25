import { describe, expect, it } from 'vitest';
import { applyPatch, parseSiteConfig, type SiteConfig } from './index';
import { validConfig } from './fixtures';

function base(): SiteConfig {
  const r = parseSiteConfig(validConfig());
  if (!r.ok) throw new Error('fixture invalid');
  return r.config;
}

describe('applyPatch', () => {
  it('applies a valid multi-op patch on a copy', () => {
    const cfg = base();
    const before = JSON.stringify(cfg);
    const r = applyPatch(cfg, [
      { op: 'updateBusiness', value: { tagline: 'New tagline' } },
      { op: 'updateTheme', value: { colors: { primary: '#0A7F3F' }, motion: { preset: 'energetic' } } },
      { op: 'updateSection', sectionId: 's1', props: { headline: 'Stronger every day' } },
      { op: 'moveSection', sectionId: 's3', toIndex: 0 },
      {
        op: 'addSection',
        pageId: 'about',
        section: {
          id: 'f1',
          type: 'faq',
          variant: 'accordion',
          visible: true,
          props: { items: [{ question: 'Q?', answer: [{ type: 'text', text: 'A.' }] }] },
        },
      },
    ]);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.config.business.tagline).toBe('New tagline');
      expect(r.config.business.name).toBe('Iron Pulse Fitness');
      expect(r.config.theme.colors.primary).toBe('#0A7F3F');
      expect(r.config.theme.colors.secondary).toBe('#111827');
      expect(r.config.pages[0]?.sections[0]?.id).toBe('s3');
      expect(r.config.pages[1]?.sections).toHaveLength(1);
    }
    expect(JSON.stringify(cfg)).toBe(before);
  });
  it('removes a section', () => {
    const r = applyPatch(base(), [{ op: 'removeSection', sectionId: 's2' }]);
    expect(r.ok && r.config.pages[0]?.sections.map((s) => s.id)).toEqual(['s1', 's3']);
  });

  it('rejects operations outside the closed set and unknown keys', () => {
    const cfg = base();
    for (const patch of [
      [{ op: 'deletePage', pageId: 'home' }],
      [{ op: 'updateBusiness', value: { name: 'x' }, extra: 1 }],
      [{ op: 'updateBusiness', value: { evil: 1 } }],
      [{ op: 'updateTheme', value: { colors: { primary: 'javascript:x' } } }],
      [],
      'nope',
      null,
      Array.from({ length: 51 }, () => ({ op: 'removeSection', sectionId: 's1' })),
    ]) {
      expect(applyPatch(cfg, patch).ok).toBe(false);
    }
  });
  it('rejects a patch whose result is invalid, leaving nothing applied', () => {
    const cfg = base();
    for (const patch of [
      [{ op: 'updateSection', sectionId: 's1', props: { headline: '<script>x</script>' } }],
      [{ op: 'updateSection', sectionId: 's1', variant: 'bogus' }],
      [{ op: 'updateSection', sectionId: 's1', props: { headline: 'ok', onclick: 'x' } }],
      [
        {
          op: 'addSection',
          pageId: 'home',
          section: { id: 's1', type: 'map', variant: 'link-card', visible: true, props: {} },
        },
      ],
      [{ op: 'updateSection', sectionId: 'missing', visible: false }],
      [{ op: 'removeSection', sectionId: 'missing' }],
      [
        {
          op: 'addSection',
          pageId: 'missing',
          section: { id: 'z', type: 'map', variant: 'link-card', visible: true, props: {} },
        },
      ],
    ]) {
      const r = applyPatch(cfg, patch);
      expect(r.ok).toBe(false);
    }
    expect(cfg.pages[0]?.sections[0]?.id).toBe('s1');
  });
  it('does not allow prototype pollution through merge keys', () => {
    const r = applyPatch(
      base(),
      JSON.parse('[{"op":"updateBusiness","value":{"__proto__":{"polluted":true}}}]'),
    );
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(r.ok === false || r.ok === true).toBe(true);
  });
});

describe('page operations (P3 S4, FR-BLD-03)', () => {
  const page = { id: 'offers', path: '/offers', title: 'Offers', sections: [] };

  it('addPage inserts the page and links it from the navigation (unless told not to)', () => {
    const r = applyPatch(base(), [{ op: 'addPage', page, index: 1 }]);
    if (!r.ok) throw new Error(JSON.stringify(r.issues));
    expect(r.config.pages.map((p) => p.id)).toEqual(['home', 'offers', 'about']);
    expect(r.config.navigation.items.at(-1)).toEqual({ label: 'Offers', target: '/offers' });
    const quiet = applyPatch(base(), [{ op: 'addPage', page, addToNavigation: false }]);
    expect(quiet.ok && quiet.config.navigation.items.some((i) => i.target === '/offers')).toBe(false);
  });

  it('a page whose id or path is already used is refused', () => {
    expect(applyPatch(base(), [{ op: 'addPage', page: { ...page, id: 'about' } }]).ok).toBe(false);
    expect(applyPatch(base(), [{ op: 'addPage', page: { ...page, path: '/about' } }]).ok).toBe(false);
  });

  it('removePage removes the page and its navigation links; the home page stays', () => {
    const r = applyPatch(base(), [{ op: 'removePage', pageId: 'about' }]);
    if (!r.ok) throw new Error(JSON.stringify(r.issues));
    expect(r.config.pages.map((p) => p.id)).toEqual(['home']);
    expect(r.config.navigation.items.map((i) => i.target)).toEqual(['/']);
    const home = applyPatch(base(), [{ op: 'removePage', pageId: 'home' }]);
    expect(home.ok).toBe(false);
    expect(!home.ok && home.issues[0]?.message).toBe('The home page cannot be removed');
    expect(applyPatch(base(), [{ op: 'removePage', pageId: 'nope' }]).ok).toBe(false);
  });

  it('movePage reorders pages', () => {
    const r = applyPatch(base(), [{ op: 'movePage', pageId: 'about', toIndex: 0 }]);
    expect(r.ok && r.config.pages.map((p) => p.id)).toEqual(['about', 'home']);
  });

  it('P3 S10c: setBusiness replaces the block, so a field left out is removed; updateBusiness keeps it', () => {
    const cfg = base();
    const {
      phone: _phone,
      whatsapp: _whatsapp,
      ...rest
    } = { ...cfg.business, phone: '+919811111111', whatsapp: '+919811111111' };
    const merged = applyPatch(cfg, [{ op: 'updateBusiness', value: { phone: '+919811111111' } }]);
    expect(merged.ok && merged.config.business.phone).toBe('+919811111111');
    if (!merged.ok) return;
    const kept = applyPatch(merged.config, [{ op: 'updateBusiness', value: rest }]);
    expect(kept.ok && kept.config.business.phone).toBe('+919811111111');
    const set = applyPatch(merged.config, [{ op: 'setBusiness', value: rest }]);
    expect(set.ok).toBe(true);
    expect(set.ok && 'phone' in set.config.business).toBe(false);
    expect(set.ok && set.config.business.name).toBe(cfg.business.name);
    // The whole block must still be valid: no name is refused.
    const { name: _name, ...nameless } = rest;
    expect(applyPatch(merged.config, [{ op: 'setBusiness', value: nameless }]).ok).toBe(false);
  });

  it('DG-48: a refused business or theme field is named as in the config, for the editor form', () => {
    const cfg = base();
    const bad = applyPatch(cfg, [
      { op: 'setBusiness', value: { ...cfg.business, whatsapp: '+91 98765 43211' } },
    ]);
    expect(bad.ok).toBe(false);
    expect(!bad.ok && bad.issues.map((i) => [i.path, i.message])).toEqual([
      ['business.whatsapp', 'Digits only, optional leading +'],
    ]);
    const merged = applyPatch(cfg, [{ op: 'updateBusiness', value: { phone: 'call me' } }]);
    expect(!merged.ok && merged.issues.map((i) => i.path)).toEqual(['business.phone']);
    const theme = applyPatch(cfg, [{ op: 'updateTheme', value: { colors: { primary: 'red' } } }]);
    expect(!theme.ok && theme.issues[0]!.path).toBe('theme.colors.primary');
  });
});
