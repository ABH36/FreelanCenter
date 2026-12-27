import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { resolveCta } from '@platform/blocks';
import { parseSiteConfig } from '@platform/schema';
import { runPreflight } from '@platform/workspaces';

// P4 S9: the publish check and the renderer live in two packages and must agree on which buttons work. They did not:
// a WhatsApp button on a site with only a phone number passed the check, and the site left it out without a word.
const template = (
  JSON.parse(
    readFileSync(new URL('../../../packages/templates/seed/builtin-templates.json', import.meta.url), 'utf8'),
  ) as { templates: { config: Record<string, unknown> }[] }
).templates[0]!.config;

const NUMBERS = [
  {},
  { phone: '+919811111111' },
  { whatsapp: '+919811111112' },
  { email: 'a@b.test' },
] as const;

describe('a button is reported exactly when the site leaves it out', () => {
  it.each((['whatsapp', 'tel', 'mailto'] as const).flatMap((a) => NUMBERS.map((n) => [a, n] as const)))(
    '%s with %o',
    (action, contact) => {
      const cta = { label: 'Contact', action };
      const parsed = parseSiteConfig({
        ...template,
        business: { name: 'Sharma Gym', category: 'gym', ...contact },
        pages: [
          {
            id: 'home',
            path: '/',
            title: 'Home',
            sections: [
              {
                id: 'hero',
                type: 'hero',
                variant: 'centered',
                visible: true,
                props: { headline: 'Hello', primaryCta: cta },
              },
            ],
          },
        ],
        navigation: { items: [] },
        footer: { variant: 'simple', showPlatformBadge: true, floatingAction: 'none' },
      });
      if (!parsed.ok) throw new Error('config invalid');
      const reported = runPreflight({ config: parsed.config, kind: 'live' }).checks.some(
        (c) => c.rule === 'broken-link',
      );
      expect(reported).toBe(resolveCta(cta, parsed.config.business) === null);
    },
  );
});
