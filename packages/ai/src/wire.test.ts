import { applyPatch, BLOCK_TYPES, BLOCKS, parseSiteConfig, sampleSection } from '@platform/schema';
import { getBuiltInTemplate } from '@platform/templates';
import { describe, expect, it } from 'vitest';
import { toOperations } from './wire';

const parsed = parseSiteConfig(getBuiltInTemplate('gym-bold')?.config);
if (!parsed.ok) throw new Error('template is not valid');
const gym = parsed.config;
const answer = (...operations: unknown[]) => ({ summary: 'test', operations });
const apply = (...operations: unknown[]) => {
  const c = toOperations(answer(...operations), gym);
  if (!c.ok) return null;
  const patched = applyPatch(gym, c.operations);
  return patched.ok ? patched.config : null;
};

describe('conversion', () => {
  it.each(BLOCK_TYPES)('%s: a new section of this type survives both forms', (type) => {
    const variant = BLOCKS[type].variants[0];
    const { props } = sampleSection(type, variant, 'x');
    const people = type === 'team' || type === 'testimonials';
    for (const content of [
      { type, variant: null, visible: null, props },
      { type, variant, visible: true, propsJson: JSON.stringify(props) },
    ]) {
      const section = apply({ op: 'addSection', pageId: 'home', index: null, newSectionId: 'x', content });
      // Invented people are refused.
      expect(section === null).toBe(people);
    }
  });

  it('theme, SEO, order, variant, pages', () => {
    const [first, second] = gym.pages[0]!.sections;
    const content = { type: 'faq', props: sampleSection('faq', BLOCKS.faq.variants[0], 'x').props };
    const next = apply(
      { op: 'updateTheme', theme: { colors: null, radius: null, motionPreset: 'none' } },
      { op: 'updateBusiness', business: { name: null, city: 'Mumbai' } },
      { op: 'setPageSeo', pageId: 'home', title: 'New title', description: null },
      { op: 'moveSection', sectionId: second!.id, toIndex: 0 },
      { op: 'setSectionVariant', sectionId: first!.id, variant: first!.variant },
      {
        op: 'addPage',
        newPageId: 'help',
        path: '/help',
        title: 'Help',
        sections: [{ newSectionId: 'q', content }],
      },
    );
    expect(next?.theme.motion.preset).toBe('none');
    expect(next?.business).toMatchObject({ name: gym.business.name, address: { city: 'Mumbai' } });
    expect(next?.pages[0]?.seo?.title).toBe('New title');
    expect(next?.pages[0]?.seo?.description).toBe(gym.pages[0]?.seo?.description);
    expect(next?.pages[0]?.sections[0]?.id).toBe(second!.id);
    expect(next?.pages.at(-1)?.sections[0]?.id).toBe('q');
    expect(apply({ op: 'removePage', pageId: 'home' })).toBeNull();
    expect(apply({ op: 'removeSection', sectionId: first!.id })).not.toBeNull();
  });

  it('refuses unknown images, a change of section type and broken JSON', () => {
    const image = { type: 'gallery', props: { heading: null, images: [{ assetId: 'zz', alt: 'a' }] } };
    for (const op of [
      { op: 'addSection', pageId: 'home', newSectionId: 'g', content: image },
      { op: 'replaceSectionContent', sectionId: 'hero', content: { type: 'map', props: {} } },
      { op: 'replaceSectionContent', sectionId: 'hero', content: { type: 'hero', propsJson: '{' } },
      { op: 'replaceSectionContent', sectionId: 'hero', content: null },
    ])
      expect(apply(op)).toBeNull();
    for (const bad of [null, 'x', [], {}, { operations: 'x' }]) expect(toOperations(bad, gym).ok).toBe(false);
  });
});
