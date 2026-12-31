/**
 * P3 S7a: preflight before publishing (FR-PUB-04; module 06; approved 2026-11-15). Rule-based here; P4 adds AI
 * review on top. A pure function of the draft (and the template it came from), so the editor shows exactly what the
 * server will enforce: `publish` runs the same function inside its transaction and refuses on any blocking check.
 *
 * Blocking vs warning (approved decisions 2 and 3, and the rules below):
 *   schema              the draft is not a valid SiteConfig                                   blocking (both)
 *   demo-contact        the template's demo business name, phone, WhatsApp, e-mail or (P4 S9)  blocking for Live,
 *                       street address is still on the site (visitors would call a stranger)     warning for Staging
 *   demo-people         testimonials or team members from the template or "Add section" are   blocking for Live,
 *                       still on the site (made-up customers and staff shown as real; DG-48)   warning for Staging
 *   demo-figures        figures or prices of the template are still on the site (DG-62). Only a       blocking for Live,
 *                       list in which nothing was changed blocks; single ones always just warn, also  warning for Staging
 *                       under a new name or in another place of the same section (DG-64)
 *   broken-link         a button or text link points to a page or section that does not exist,  blocking for Live,
 *                       or a call/WhatsApp/e-mail button has no number or address to use, so      warning for Staging
 *                       the site leaves it out (P4 S9: the same rule as the renderer). Only a warning for the
 *                       WhatsApp button of the menu and the floating one when there is a phone number: the editor
 *                       cannot change those two, so a business without WhatsApp could never go live
 *   form-destination    a contact form is shown but messages are not delivered until lead        warning (decision 2;
 *                       capture exists (module 09, P5)                                            blocking from P5)
 *   placeholder-text    text added by "Add section" was left unchanged                          warning
 *   alt-text            an image description is too short or generic for screen readers         warning
 *   contrast            theme colours below WCAG AA                                              warning
 *   seo                 a page has no search title or description                               warning
 *   mobile-overflow     a word too long to wrap on a phone screen                                warning
 *   empty-page          the home page shows no section                                           warning
 *   category            the project and the site name different business categories (DG-49)        warning
 *   P4 S9 (site-checks.ts; FR-SEO-04, FR-AI-09)                                               warning
 *                       other-phone, other-name, other-address, business-details,
 *                       headline-length, claim-risk, and more of placeholder-text
 * Hidden sections are skipped: visitors never see them.
 */
import {
  SAMPLE_TEXTS,
  type SiteConfig,
  findDemoSeo,
  parseSiteConfig,
  sampleSection,
  sectionName,
} from '@platform/schema';
import { brandTexts, findBrandName } from './brands';
import { siteCategory, siteCategoryLabel } from './categories';
import { sampleFigureFinder } from './sample-figures';
import { type SiteCheckRule, checkSite } from './site-checks';
import { contrastChecks } from '@platform/ui/color';

export type PublishKind = 'staging' | 'live';
export type PreflightLevel = 'blocking' | 'warning';

export type PreflightRule =
  | 'schema'
  | 'demo-contact'
  | 'demo-seo'
  | 'demo-people'
  | 'demo-figures'
  | 'brand-name'
  | 'broken-link'
  | 'form-destination'
  | 'placeholder-text'
  | 'alt-text'
  | 'contrast'
  | 'seo'
  | 'mobile-overflow'
  | 'empty-page'
  | 'category'
  | SiteCheckRule;

export interface PreflightCheck {
  rule: PreflightRule;
  level: PreflightLevel;
  /** Plain words for the person publishing. Never contains the site's content beyond short labels. */
  message: string;
  /** Where on the site, in words ("Home > Contact"), when it is about one place. */
  where?: string;
}

export interface PreflightResult {
  /** No blocking check: publishing this kind is allowed. */
  ok: boolean;
  checks: PreflightCheck[];
}

export const PREFLIGHT_LIMITS = {
  /** Longest unbroken word that still wraps on a 320 px wide phone at body size. */
  maxWordLength: 28,
  minAltLength: 5,
  /** Checks of one rule listed one by one; the rest are summarised. */
  perRule: 8,
} as const;

const SAMPLES = new Set(SAMPLE_TEXTS);
const sampleStats = sampleSection('stats', 'row', 'sample');
const SAMPLE_FIGURE = sampleStats.type === 'stats' ? sampleStats.props.items[0]?.value : undefined;
const GENERIC_ALT =
  /^(image|img|photo|picture|pic|logo|banner|untitled|screenshot)\s*\d*$|\.(jpe?g|png|webp|gif)$/i;
const URLISH = /^(https?:|mailto:|tel:|www\.)/i;

type Json = unknown;

function* strings(value: Json, path: string[] = []): Generator<{ text: string; key: string }> {
  if (typeof value === 'string') yield { text: value, key: path[path.length - 1] ?? '' };
  else if (Array.isArray(value)) for (const v of value) yield* strings(v, path);
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, Json>)) yield* strings(v, [...path, k]);
  }
}

function* objects(value: Json): Generator<Record<string, Json>> {
  if (Array.isArray(value)) for (const v of value) yield* objects(v);
  else if (value && typeof value === 'object') {
    yield value as Record<string, Json>;
    for (const v of Object.values(value as Record<string, Json>)) yield* objects(v);
  }
}

type Page = SiteConfig['pages'][number];

/** "Services and prices > Pricing (Skin and nails)" (DG-64: the heading only where a kind repeats on the page). */
const placeOf = (page: Page, section: Page['sections'][number]) =>
  `${page.title} > ${sectionName(section, page.sections)}`;

const sameValue = (a: string | undefined, b: string | undefined, normalise: (s: string) => string) =>
  Boolean(a && b && normalise(a) === normalise(b));
const digits = (s: string) => s.replace(/\D/g, '').slice(-10);
const lower = (s: string) => s.trim().toLowerCase();
const street = (s: string) => lower(s).replace(/[\s,.-]+/g, ' ');

// P3 S10c: what the brand-name check says, by review state (the S10b text promised a review that never started).
const BRAND_REVIEW_TEXT: Record<BrandReviewState, string> = {
  cleared: '',
  none: 'To protect visitors from phishing, this site needs a review by the platform team before it can go live: use "Send for review" in the Live checks. Contact support if this is your own business.',
  pending:
    'It was sent to the platform team for review; Live publishing opens once they clear it. Contact support if this is urgent.',
  held: 'The platform team reviewed it and did not clear it, so this site cannot go live with this name. Contact support.',
};

/**
 * P3 S10c: where the platform's brand-name review of a project stands (`app.brand_review_state`): none asked yet,
 * waiting (an open system report), cleared (a platform admin dismissed it) or held (actioned, not cleared).
 */
export type BrandReviewState = 'none' | 'pending' | 'cleared' | 'held';

export function runPreflight(input: {
  config: unknown;
  kind: PublishKind;
  /** The catalogue template the draft started from, to recognise its demo contact details. */
  template?: unknown;
  /** DG-49: the category on the project's page; the site has its own in Business details. */
  projectCategory?: string | null;
  /** P3 S10b: the project's platform addresses, for the brand-name check. */
  hostnames?: readonly string[];
  /** P3 S10c: the platform's brand-name review of this project ('cleared' lets the name through). */
  brandReview?: BrandReviewState;
}): PreflightResult {
  const parsed = parseSiteConfig(input.config);
  if (!parsed.ok) {
    return {
      ok: false,
      checks: [
        {
          rule: 'schema',
          level: 'blocking',
          message: 'The site data is not valid. Reload the editor; if this stays, contact support.',
        },
      ],
    };
  }
  const config = parsed.config;
  const strict: PreflightLevel = input.kind === 'live' ? 'blocking' : 'warning';
  const checks: PreflightCheck[] = [];
  const add = (check: PreflightCheck) => checks.push(check);

  // ---- P3 S10b (FR-ABU-02): a bank, payment or government brand in the name or address waits for a platform review
  const review = input.brandReview ?? 'none';
  const brand =
    review === 'cleared' ? null : findBrandName(brandTexts(config.business.name, input.hostnames ?? []));
  if (brand) {
    add({
      rule: 'brand-name',
      level: strict,
      message: `The business name or web address uses "${brand.toUpperCase()}", the name of a bank, payment or government service. ${BRAND_REVIEW_TEXT[review]}`,
      where: 'Business details',
    });
  }

  // ---- DG-49: Google's structured data and the WhatsApp greeting follow the site's category, not the project's
  const expected = siteCategory(input.projectCategory);
  if (expected && expected !== config.business.category) {
    add({
      rule: 'category',
      level: 'warning',
      message: `The site is set to "${siteCategoryLabel(config.business.category)}", but the project is "${siteCategoryLabel(expected)}". Google and the WhatsApp greeting use the site's category. Correct it in Business details, or change the project's category on its page.`,
      where: 'Business details',
    });
  }

  // ---- demo contact details (decision 3)
  const demo = input.template ? parseSiteConfig(input.template) : null;
  if (demo?.ok) {
    const a = config.business;
    const b = demo.config.business;
    const left: string[] = [];
    if (sameValue(a.name, b.name, lower)) left.push('business name');
    if (sameValue(a.phone, b.phone, digits)) left.push('phone number');
    if (sameValue(a.whatsapp, b.whatsapp, digits)) left.push('WhatsApp number');
    if (sameValue(a.email, b.email, lower)) left.push('e-mail address');
    // P4 S9: visitors would be sent to a street in another city.
    if (sameValue(a.address?.line1, b.address?.line1, street)) left.push('street address');
    if (left.length) {
      add({
        rule: 'demo-contact',
        level: strict,
        message: `The template's sample ${left.length > 1 ? `${left.slice(0, -1).join(', ')} and ${left[left.length - 1]}` : left[0]} ${left.length > 1 ? 'are' : 'is'} still on the site. Replace ${left.length > 1 ? 'them' : 'it'} with the business's own in Business details.`,
        where: 'Business details',
      });
    }
    // P3 S9d (DG-40): page search titles and descriptions that still name the demo business (the browser tab and
    // search results would show it). Same weight as the demo contact details: blocks Live, warns on Staging.
    const pages = findDemoSeo(config, b.name);
    if (pages.length) {
      const names = pages.map((p) => `"${p.pageTitle}"`);
      add({
        rule: 'demo-seo',
        level: strict,
        message: `The search title or description of ${pages.length > 1 ? 'the pages' : 'the page'} ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''} still names the template's sample business "${b.name}". Use "Replace the sample name" in a page's settings, or edit the texts there.`,
        where: 'Page settings',
      });
    }
  }

  // ---- DG-48 (usability test 2026-12-25): made-up testimonials and team members. The template's and the "Add
  // section" samples are invented people; shown on a live site they read as real customers and staff.
  const samplePeople = new Set<string>();
  for (const text of SAMPLE_TEXTS) samplePeople.add(lower(text));
  if (demo?.ok) {
    for (const page of demo.config.pages)
      for (const section of page.sections) {
        if (section.type === 'testimonials')
          for (const t of section.props.items) samplePeople.add(lower(t.quote));
        if (section.type === 'team') for (const m of section.props.members) samplePeople.add(lower(m.name));
      }
  }
  for (const page of config.pages) {
    for (const section of page.sections) {
      if (!section.visible) continue;
      const where = placeOf(page, section);
      if (section.type === 'testimonials') {
        const left = section.props.items.filter((t) => samplePeople.has(lower(t.quote))).length;
        if (left)
          add({
            rule: 'demo-people',
            level: strict,
            message: `${left === 1 ? 'A sample testimonial is' : `${left} sample testimonials are`} still on the site. They are made up: replace ${left === 1 ? 'it' : 'them'} with real customers' words (with their permission), or hide the section.`,
            where,
          });
      }
      if (section.type === 'team') {
        const left = section.props.members.filter((m) => samplePeople.has(lower(m.name))).length;
        if (left)
          add({
            rule: 'demo-people',
            level: strict,
            message: `${left === 1 ? 'A sample team member is' : `${left} sample team members are`} still on the site. They are made up: replace ${left === 1 ? 'it' : 'them'} with the real team, or hide the section.`,
            where,
          });
      }
    }
  }

  // ---- DG-62: made-up figures and prices of the template
  if (demo?.ok) {
    const find = sampleFigureFinder(demo.config);
    for (const page of config.pages)
      for (const section of page.sections) {
        const found = section.visible ? find(section) : null;
        if (!found) continue;
        const { kind, left, untouched } = found;
        const what = left === 1 ? `${kind} is` : `${left} ${kind}s are`;
        add({
          rule: 'demo-figures',
          level: untouched ? strict : 'warning',
          message: untouched
            ? `${left} sample ${kind}s are still on the site. They are made up: replace them with the business's real ${kind}s, or hide the section.`
            : `${left === 1 ? 'One ' : ''}${what} the same as in the template. Put in the business's own, or leave ${left === 1 ? 'it' : 'them'} if ${left === 1 ? 'it is' : 'they are'} right.`,
          where: placeOf(page, section),
        });
      }
  }

  // ---- links and buttons
  const sectionsByPath = new Map(
    config.pages.map((p) => [p.path, new Set(p.sections.filter((s) => s.visible).map((s) => s.id))]),
  );
  const brokenTarget = (target: string): string | null => {
    if (!target.startsWith('/') && !target.startsWith('#')) return null; // external, checked by the schema
    const [base = '', anchor] = target.split('#');
    const sections = sectionsByPath.get(base === '' ? '/' : base);
    if (!sections) return 'a page that does not exist';
    if (anchor !== undefined && !sections.has(anchor)) return 'a section that does not exist or is hidden';
    return null;
  };
  const business = config.business;
  const contactMissing = (action: string): string | null => {
    // P4 S9: what `resolveCta` (packages/blocks) needs to show the button. A phone number is not taken for WhatsApp (it
    // may be a landline), so the button would be missing; a call button does fall back to the WhatsApp number.
    if (action === 'whatsapp' && !business.whatsapp) return 'a WhatsApp number';
    if (action === 'tel' && !business.phone && !business.whatsapp) return 'a phone number';
    if (action === 'mailto' && !business.email) return 'an e-mail address';
    return null;
  };
  const linkIssues: PreflightCheck[] = [];
  const checkLinks = (value: Json, where: string) => {
    for (const obj of objects(value)) {
      if (typeof obj['action'] === 'string' && typeof obj['label'] === 'string') {
        const missing = contactMissing(obj['action']);
        const broken = typeof obj['target'] === 'string' ? brokenTarget(obj['target']) : null;
        if (missing) {
          linkIssues.push({
            rule: 'broken-link',
            level: strict,
            message: `The button "${obj['label'].slice(0, 40)}" needs ${missing} in Business details.`,
            where,
          });
        } else if (broken && (obj['action'] === 'link' || obj['action'] === 'scroll')) {
          linkIssues.push({
            rule: 'broken-link',
            level: strict,
            message: `The button "${obj['label'].slice(0, 40)}" goes to ${broken}.`,
            where,
          });
        }
      } else if (obj['type'] === 'link' && typeof obj['href'] === 'string') {
        const broken = brokenTarget(obj['href']);
        if (broken) {
          linkIssues.push({
            rule: 'broken-link',
            level: strict,
            message: `The text link "${String(obj['text'] ?? '').slice(0, 40)}" goes to ${broken}.`,
            where,
          });
        }
      }
    }
  };
  // The editor cannot change these two buttons. Without WhatsApp but with a phone the site works, just without them.
  const leftOut = (button: string, where: string) =>
    add({
      rule: 'broken-link',
      level: 'warning',
      message: `${button} is not shown, because there is no WhatsApp number. Add one in Business details if the business uses WhatsApp.`,
      where,
    });
  const phoneOnly = Boolean(business.phone && !business.whatsapp);
  const menuButton = config.navigation.cta;
  if (menuButton?.action === 'whatsapp' && phoneOnly)
    leftOut(`The menu button "${menuButton.label.slice(0, 40)}"`, 'Navigation');
  else if (menuButton) checkLinks(menuButton, 'Navigation');
  for (const item of config.navigation.items) {
    const broken = brokenTarget(item.target);
    if (broken) {
      linkIssues.push({
        rule: 'broken-link',
        level: strict,
        message: `The menu link "${item.label.slice(0, 40)}" goes to ${broken}.`,
        where: 'Navigation',
      });
    }
  }
  const floating = config.footer.floatingAction;
  if ((floating === 'whatsapp' || floating === 'both') && phoneOnly) {
    leftOut('The floating WhatsApp button', 'Footer');
  } else if ((floating === 'whatsapp' || floating === 'both') && contactMissing('whatsapp')) {
    linkIssues.push({
      rule: 'broken-link',
      level: strict,
      message: 'The floating WhatsApp button needs a WhatsApp number in Business details.',
      where: 'Footer',
    });
  }
  if ((floating === 'call' || floating === 'both') && contactMissing('tel')) {
    linkIssues.push({
      rule: 'broken-link',
      level: strict,
      message: 'The floating call button needs a phone number in Business details.',
      where: 'Footer',
    });
  }

  // ---- P4 S9: name, address and phone in the texts, and wording (warnings)
  const site = checkSite(config, {
    demoName: demo?.ok ? demo.config.business.name : null,
    reported: (text) => SAMPLES.has(text),
    placeOf,
  }).map((f): PreflightCheck => ({ ...f, level: 'warning' }));
  const siteChecks = (rule: SiteCheckRule) => site.filter((c) => c.rule === rule);

  // ---- per section
  const placeholders: PreflightCheck[] = [];
  const alts: PreflightCheck[] = [];
  const overflow: PreflightCheck[] = [];
  let form: string | null = null;
  const checkAlt = (value: Json, where: string) => {
    for (const obj of objects(value)) {
      if (typeof obj['assetId'] === 'string' && typeof obj['alt'] === 'string') {
        const alt = obj['alt'].trim();
        if (alt.length < PREFLIGHT_LIMITS.minAltLength || GENERIC_ALT.test(alt)) {
          alts.push({
            rule: 'alt-text',
            level: 'warning',
            message: `An image is described only as "${alt.slice(0, 30)}". Say what the picture shows, for people who cannot see it.`,
            where,
          });
        }
      }
    }
  };
  if (business.logo) checkAlt(business.logo, 'Business details');
  for (const page of config.pages) {
    for (const section of page.sections) {
      if (!section.visible) continue;
      const where = placeOf(page, section);
      checkLinks(section.props, where);
      checkAlt(section.props, where);
      const seen = new Set<string>();
      // P4 S9: "Years of experience" under a real figure is a finished text (Wedding Royal uses it), not a leftover.
      const realFigures = new Set(
        section.type === 'stats'
          ? section.props.items.filter((i) => i.value !== SAMPLE_FIGURE).map((i) => i.label)
          : [],
      );
      for (const { text, key } of strings(section.props)) {
        // DG-48: a sample quote or team name is reported once, by demo-people.
        const person =
          (section.type === 'testimonials' && key === 'quote') || (section.type === 'team' && key === 'name');
        if (!person && !realFigures.has(text) && SAMPLES.has(text) && !seen.has(text)) {
          seen.add(text);
          placeholders.push({
            rule: 'placeholder-text',
            level: 'warning',
            message: `The sample text "${text.slice(0, 40)}" is still there. Write the business's own.`,
            where,
          });
        }
        if (key === 'href' || key === 'target' || key === 'assetId') continue;
        const long = text
          .split(/\s+/)
          .find((w) => w.length > PREFLIGHT_LIMITS.maxWordLength && !URLISH.test(w));
        if (long) {
          overflow.push({
            rule: 'mobile-overflow',
            level: 'warning',
            message: `"${long.slice(0, 24)}..." is one very long word and may not fit on a phone screen. Add spaces or shorten it.`,
            where,
          });
        }
      }
      if (section.type === 'contact' && section.variant !== 'details' && !form) form = where;
    }
  }
  const limit = (list: PreflightCheck[]) => {
    for (const c of list.slice(0, PREFLIGHT_LIMITS.perRule)) add(c);
    if (list.length > PREFLIGHT_LIMITS.perRule) {
      add({
        rule: list[0]!.rule,
        level: list[0]!.level,
        message: `And ${list.length - PREFLIGHT_LIMITS.perRule} more like this.`,
      });
    }
  };
  // Blocking ones first, so the list starts with what must be fixed.
  limit(linkIssues);
  if (form) {
    // P4 S9 production check: name only the ways that work on this site (a call button also uses the WhatsApp number).
    const ways = business.whatsapp ? 'call or message on WhatsApp' : business.phone ? 'call' : null;
    add({
      rule: 'form-destination',
      level: 'warning',
      message: `The contact form is shown, but its messages are not delivered yet (lead capture comes in a later update).${ways ? ` Visitors can still ${ways}.` : ''}`,
      where: form,
    });
  }
  for (const rule of ['business-details', 'other-phone', 'other-address', 'other-name'] as const)
    limit(siteChecks(rule));
  limit([...placeholders, ...siteChecks('placeholder-text')]);
  limit(siteChecks('claim-risk'));
  limit(siteChecks('headline-length'));
  limit(alts);

  // ---- theme, SEO, layout
  const contrast = contrastChecks(config.theme.colors, config.theme.buttons.style);
  if (contrast.length) {
    add({
      rule: 'contrast',
      level: 'warning',
      message: `${contrast.length} colour pair${contrast.length > 1 ? 's are' : ' is'} hard to read (for example ${contrast[0]!.pair}). Pick a ready-made palette in Theme.`,
      where: 'Theme',
    });
  }
  for (const page of config.pages) {
    const missing = [!page.seo?.title && 'title', !page.seo?.description && 'description'].filter(Boolean);
    if (missing.length) {
      add({
        rule: 'seo',
        level: 'warning',
        message: `The page has no search ${missing.join(' or ')}. Add ${missing.length > 1 ? 'them' : 'it'} so the page shows well on Google.`,
        where: page.title,
      });
    }
  }
  limit(overflow);
  const home = config.pages.find((p) => p.path === '/');
  if (home && !home.sections.some((s) => s.visible)) {
    add({
      rule: 'empty-page',
      level: 'warning',
      message: 'The home page shows no section.',
      where: home.title,
    });
  }

  checks.sort((a, b) => (a.level === b.level ? 0 : a.level === 'blocking' ? -1 : 1));
  return { ok: !checks.some((c) => c.level === 'blocking'), checks };
}
