/**
 * P3 S10b (FR-ABU-02; plan approved by the Owner 2026-12-23): a tenant site can never ask a visitor for a password.
 * No block or variant renders a password (or card or one-time code) field, the lead form offers only its fixed fields,
 * and nothing in the site schema lets a tenant add a field of another type. A phishing page needs such a field, so
 * this guard is part of the anti-phishing baseline (module 15).
 */
import { describe, expect, it } from 'vitest';
import { CONTACT_FIELDS, buildJsonSchemas } from '@platform/schema';
import { renderDocument, renderSections } from './index';
import { allDefaultSections, baseConfig, ctxFor, html, parsed } from './test-helpers';

const SECRET_INPUT =
  /type=["']?password|autocomplete=["']?(current-password|new-password|one-time-code|cc-)/i;
const SECRET_WORD = /password|passcode|passwd|\botp\b|\bpin\b|\bcvv\b|card.?number/i;

/** Every section with every variant, and the contact form with all of its fields. */
function everything() {
  return allDefaultSections().map((s) =>
    s.type === 'contact' ? { ...s, props: { ...s.props, fields: [...CONTACT_FIELDS] } } : s,
  );
}

describe('no block renders a password field', () => {
  it('every block and variant, with the lead form on, has no password, card or one-time-code input', () => {
    const cfg = parsed(baseConfig(everything()));
    const out = renderSections(cfg.pages[0]!.sections, ctxFor(cfg, { leadForm: { action: '/api/leads' } }))
      .nodes.map((n) => html(n.node))
      .join('');
    expect(out).toContain('type="tel"'); // the form did render
    expect(out).not.toMatch(SECRET_INPUT);
    const inputTypes = new Set([...out.matchAll(/<input[^>]*\stype="([^"]+)"/g)].map((m) => m[1]));
    for (const type of inputTypes)
      expect(['text', 'tel', 'email', 'date', 'hidden', 'checkbox']).toContain(type);
  });

  it('the full public page has none either', () => {
    const r = renderDocument({
      config: baseConfig(everything()),
      path: '/',
      origin: 'https://iron-pulse.sites.example.test',
      mode: 'public',
      leadForm: { action: '/api/leads' },
    });
    if (r.kind !== 'page') throw new Error(`expected page, got ${r.kind}`);
    expect(r.html).not.toMatch(SECRET_INPUT);
  });

  it('the schema has no password-like property and the form fields are a fixed list', () => {
    expect([...CONTACT_FIELDS].filter((f) => SECRET_WORD.test(f))).toEqual([]);
    const keys: string[] = [];
    const walk = (node: unknown) => {
      if (Array.isArray(node)) node.forEach(walk);
      else if (node && typeof node === 'object')
        for (const [k, v] of Object.entries(node)) {
          if (k === 'properties' && v && typeof v === 'object') keys.push(...Object.keys(v));
          walk(v);
        }
    };
    walk(buildJsonSchemas()['site-config.schema.json']);
    expect(keys.length).toBeGreaterThan(20);
    expect(keys.filter((k) => SECRET_WORD.test(k))).toEqual([]);
  });
});
