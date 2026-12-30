/**
 * P4 S9 (FR-SEO-04 name, address and phone; FR-AI-09 rule-based part; plan approved by the Owner 2026-12-27): what
 * the texts of a site say, compared with its Business details, and wording that hurts a local business. No AI and no
 * I/O: `runPreflight` calls it, so the editor and the server see the same findings. Everything here is a warning
 * (Owner decision 1): a second branch may well have another number.
 *
 *   other-phone       a phone or WhatsApp number in a text, button or search text that is not in Business details
 *   other-name        the template's sample name in a text, or the own name joined or one letter off ("SharmaGym")
 *   other-address     another PIN code than the one in Business details, where the text clearly speaks of an address
 *   business-details  no phone number, or no address, in Business details
 *   headline-length   a main headline that takes too many lines on a phone
 *   placeholder-text  "lorem ipsum", "[your name]", "xxx" and the like
 *   claim-risk        promises that must be provable ("100% guaranteed", "No. 1", "pakka ilaaj"); English, Hindi, Hinglish
 *
 * On purpose not found: an address written differently (only its PIN code is compared), a landline without its area
 * code, toll-free numbers, the name in another script. Tone and style need the AI part of S9 (on hold).
 */
import { type SiteConfig, demoNamePattern } from '@platform/schema';

export type SiteCheckRule =
  | 'other-phone'
  | 'other-name'
  | 'other-address'
  | 'business-details'
  | 'headline-length'
  | 'placeholder-text'
  | 'claim-risk';

export interface SiteFinding {
  rule: SiteCheckRule;
  message: string;
  where: string;
}

export const SITE_CHECK_LIMITS = {
  /** About four lines on a phone 320 to 390 px wide, at the size of the main headline (.pb-h1) and of a banner. */
  heroHeadline: 60,
  bannerHeadline: 80,
  /** Shorter names (letters and digits only) are too close to everyday words to look for misspellings. */
  minNameLength: 8,
} as const;

interface SiteText {
  text: string;
  where: string;
  key: string;
  section?: SiteConfig['pages'][number]['sections'][number]['type'];
}

type Json = unknown;
const isObject = (v: Json): v is Record<string, Json> => typeof v === 'object' && v !== null;

/** Values that are not words a visitor reads. */
const NOT_TEXT = new Set(['href', 'target', 'assetId', 'action', 'icon', 'type', 'fields']);

const isRichText = (v: Json): v is Record<string, Json>[] =>
  Array.isArray(v) &&
  v.length > 0 &&
  v.every((n) => isObject(n) && (n['type'] === 'text' || n['type'] === 'link' || n['type'] === 'br'));

function* readable(value: Json, key = ''): Generator<{ text: string; key: string }> {
  if (typeof value === 'string') yield { text: value, key };
  // One text to the reader: a number with a bold part is stored as several nodes.
  else if (isRichText(value))
    yield { text: value.map((n) => (n['type'] === 'br' ? '\n' : String(n['text'] ?? ''))).join(''), key };
  else if (Array.isArray(value)) for (const v of value) yield* readable(v, key);
  else if (isObject(value))
    for (const [k, v] of Object.entries(value)) if (!NOT_TEXT.has(k)) yield* readable(v, k);
}

/** Addresses of links the visitor can follow. Buttons that call or message use Business details, not a target. */
function* linkTargets(value: Json): Generator<string> {
  if (Array.isArray(value)) for (const v of value) yield* linkTargets(v);
  else if (isObject(value)) {
    if (value['action'] === 'link' && typeof value['target'] === 'string') yield value['target'];
    if (value['type'] === 'link' && typeof value['href'] === 'string') yield value['href'];
    for (const v of Object.values(value)) yield* linkTargets(v);
  }
}

const asciiDigits = (s: string) => s.replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x0966));
const short = (s: string, max = 40) => (s.length > max ? `${s.slice(0, max)}...` : s);

// ---- phone numbers -------------------------------------------------------------------------------------------------

/**
 * Indian mobile numbers with or without 0 / 91 / +91 in any grouping, landlines with their area code, and any number
 * written with a leading "+". Bounded repetition only, so a hostile text cannot make it slow.
 */
const PHONE =
  /(?<![\p{L}\p{N}+])(?:\+\d(?:[ .()-]{0,2}\d){7,14}|(?:(?:00)?91[ .-]{0,2}|0[ .-]?)?[6-9](?:[ .-]{0,2}\d){9}|\(?0\d{2,4}\)?[ .-]{1,3}\d(?:[ .-]?\d){5,7})(?![\p{L}\p{N}])/gu;
const MONEY_BEFORE = /(?:₹|\$|\brs\.?|\binr|\brupees?|रु\.?|रुपये)\s*$/iu;

/** The part that identifies a number, however it is written: its last ten digits. */
const phoneKey = (s: string) => s.replace(/\D/g, '').slice(-10);

export function findPhones(raw: string): string[] {
  const text = asciiDigits(raw);
  const found: string[] = [];
  for (const m of text.matchAll(PHONE)) {
    const value = m[0];
    const digits = value.replace(/\D/g, '');
    if (value.startsWith('+') ? digits.length > 15 : digits.length < 10) continue;
    if (/^\(?0/.test(value) && !value.startsWith('00') && digits.length !== 11) continue;
    // Only the few characters before the number: reading the whole text again for each number is quadratic.
    const before = text.slice(Math.max(0, m.index - 12), m.index);
    // "60000-75000" is a range of amounts, and so is anything after a currency sign.
    if (/^\d+000\s*-\s*\d+000$/.test(value) || MONEY_BEFORE.test(before)) continue;
    found.push(value.trim());
  }
  return found;
}

/** The number a `tel:` or WhatsApp link opens, or null. */
export function linkedPhone(target: string): string | null {
  if (target.startsWith('tel:')) return target.slice(4);
  const wa =
    /^https:\/\/(?:wa\.me\/|(?:api|web)\.whatsapp\.com\/send\/?\?(?:[^#]*&)?phone=)(?:\+|%2B)?(\d{8,15})/i.exec(
      target,
    );
  return wa ? `+${wa[1]}` : null;
}

// ---- the business name ---------------------------------------------------------------------------------------------

const WORD = /[\p{L}\p{M}\p{N}]+/gu;
/** Web addresses, e-mail addresses and handles are written together on purpose. */
const HANDLE = /[@#]|:\/\/|[\p{L}\p{N}]\.\p{L}/u;
const words = (s: string) =>
  s
    .split(/\s+/)
    .filter((w) => !HANDLE.test(w))
    .join(' ')
    .replace(/['’]s(?![\p{L}\p{N}])/giu, '')
    .match(WORD) ?? [];
const startsLower = (w: string) => {
  const c = [...w][0] ?? '';
  return c === c.toLowerCase() && c !== c.toUpperCase();
};

/** One letter added, missing, changed, or two neighbours swapped. */
export function oneLetterOff(a: string, b: string): boolean {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
  if (a.length > b.length) return a.slice(i + 1) === b.slice(i);
  if (a.length < b.length) return a.slice(i) === b.slice(i + 1);
  return (
    a.slice(i + 1) === b.slice(i + 1) ||
    (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2))
  );
}

/** The first place where a text writes the business name joined, split or one letter off. */
export function findNameVariant(text: string, name: string): string | null {
  const own = words(name).map((w) => w.toLowerCase());
  const key = own.join('');
  if (key.length < SITE_CHECK_LIMITS.minNameLength) return null;
  const list = words(text);
  const low = list.map((w) => w.toLowerCase());
  // start[i]: how many letters stand before word i. Only parts about as long as the name are put together, so a long
  // text costs no more than reading it.
  const start = [0];
  for (const w of low) start.push(start[start.length - 1]! + w.length);
  // The correct name first: a part one word longer or shorter around it must not count as a variant.
  const correct = new Set<number>();
  for (let i = 0; i + own.length <= low.length; i += 1)
    if (own.every((w, k) => low[i + k] === w)) for (let k = i; k < i + own.length; k += 1) correct.add(k);
  for (let i = 0; i < low.length; i += 1) {
    if (startsLower(list[i]!)) continue;
    for (let end = i + 1; end <= low.length && end <= i + own.length + 1; end += 1) {
      if (correct.has(end - 1)) break;
      const length = start[end]! - start[i]!;
      if (length > key.length + 1) break;
      if (length < key.length - 1) continue;
      const joined = low.slice(i, end).join('');
      const written = () => list.slice(i, end).join(' ');
      if (joined === key) return written();
      if (end - i !== own.length || !oneLetterOff(joined, key)) continue;
      // "Sharma Gyms", and names that only differ in a number ("Studio 11"), are other words, not misspellings.
      const [short, long] = joined.length < key.length ? [joined, key] : [key, joined];
      if (long === `${short}s` && !short.endsWith('s')) continue;
      if (joined.replace(/\d/g, '') === key.replace(/\d/g, '')) continue;
      return written();
    }
  }
  return null;
}

// ---- PIN codes -----------------------------------------------------------------------------------------------------

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** PIN codes that a text clearly means as such: after the word "PIN" or after the business's own city or state. */
export function findPinCodes(raw: string, places: readonly (string | undefined)[]): string[] {
  const names = places
    .map((p) => p?.trim() ?? '')
    .filter((p) => p.length >= 3)
    .map(escapeRegExp);
  const lead = [
    '(?<!\\p{L})pin(?:[ -]?code)?(?:[ ]?(?:no\\.?|number))?',
    'postal code',
    'पिन(?:[ -]?कोड)?',
    ...names,
  ].join('|');
  const pattern = new RegExp(`(?:${lead})[ ,:.()–-]{1,4}([1-9]\\d{2} ?\\d{3})(?![\\p{L}\\p{N}])`, 'giu');
  return [...asciiDigits(raw).matchAll(pattern)].map((m) => m[1]!.replace(' ', ''));
}

// ---- wording -------------------------------------------------------------------------------------------------------

const L = '(?<![\\p{L}\\p{M}\\p{N}])';
const R = '(?![\\p{L}\\p{M}\\p{N}])';
const phrase = (body: string) => new RegExp(`${L}(?:${body})${R}`, 'iu');

const UNFINISHED: readonly RegExp[] = [
  phrase('lorem ipsum|dolor sit amet'),
  phrase('x{3,}'),
  phrase('(?:dummy|sample|placeholder) text'),
  phrase('(?:your|add|insert|write|enter) (?:text|headline|title|content|description) here'),
  /\[[^\]\n]{0,30}(?:your|name|city|phone|number|address|business|company|insert|date|price)[^\]\n]{0,30}\]/iu,
  /\{\{[^}\n]{1,40}\}\}/u,
  /^\s*your (?:business|company|shop|brand) name\s*$/iu,
  /यहा[ँं] (?:लिखें|टेक्स्ट)/u,
];

const OUTCOME =
  'results?|success|cure|treatment|weight loss|placements?|jobs?|selection|returns?|profits?|income|visa|admission';
/** "Shop No. 1" is an address, not a claim. */
const NUMBERED =
  '(?<!(?:shop|plot|flat|gate|house|door|block|floor|platform|sector|ward|road|street|unit|room|office|phone|contact|mobile|whatsapp|step|batch|gali|lane|terminal|exit|pillar|stall|counter|दुकान|प्लॉट|मकान|गली|गेट|फ्लैट)[ ]?)';

const CLAIMS: readonly RegExp[] = [
  phrase(`(?:100 ?%|hundred per ?cent) ?(?:guarante?ed?|sure|safe|pakka|cure|${OUTCOME})`),
  phrase(`guaranteed (?:${OUTCOME})|(?:${OUTCOME}) (?:are |is )?guaranteed`),
  new RegExp(`${NUMBERED}${L}(?:no\\.?|number|#|नंबर|नं\\.?) ?(?:1|one|वन)(?![\\p{L}\\p{M}\\p{N}/,-])`, 'iu'),
  /(?<![\p{L}\p{N}])#1(?![\p{L}\p{N}/-])/u,
  phrase("(?:india|world|city)['’]?s (?:best|cheapest|biggest|largest)"),
  phrase('best in (?:india|the world|the city|town)'),
  phrase('sabse (?:ac{1,2}h{1,2}[aie]|sast[aie]|behtar|best|bad[aie])'),
  phrase('सबसे (?:अच्छ[ाीे]|सस्त[ाीे]|बेहतर|बेहतरीन|बड़[ाीे])'),
  phrase('(?:permanent|complete|instant|miracle|guaranteed) (?:cure|remedy)'),
  phrase('cures? (?:for )?(?:any|all|every|cancer|diabetes|arthritis|asthma|sugar|baldness|hair ?loss)'),
  phrase('(?:no|zero|without(?: any)?) side[ -]?effects?|bina (?:kisi )?side[ -]?effects?(?: ke)?'),
  phrase('pakk[aie] (?:ila{1,2}j|results?|guarantee)|jad se (?:khatam|khatm|ila{1,2}j)'),
  phrase('(?:100 ?%|शत[- ]?प्रतिशत) ?(?:गारंटी|इलाज|सफल|सफलता|पक्का|रिज़ल्ट|परिणाम)'),
  phrase('पक्का (?:इलाज|रिज़ल्ट)|गारंटी(?:ड)? (?:इलाज|रिज़ल्ट|परिणाम)|जड़ से (?:खत्म|ख़त्म|इलाज)'),
  phrase('बिना (?:किसी )?साइड ?इफ़?ेक्ट(?:्स)?'),
  phrase('lose (?:up ?to )?\\d{1,3} ?(?:kgs?|kilos?)'),
];

const firstMatch = (text: string, patterns: readonly RegExp[]): string | null => {
  for (const p of patterns) {
    const m = p.exec(text);
    if (m) return m[0].trim();
  }
  return null;
};

export const findUnfinishedText = (text: string) => firstMatch(text, UNFINISHED);
export const findClaim = (text: string) => firstMatch(asciiDigits(text).replace(/\s+/g, ' '), CLAIMS);

// ---- the whole site ------------------------------------------------------------------------------------------------

export function checkSite(
  config: SiteConfig,
  options: {
    /** The template's sample business name, when the draft started from one. */
    demoName?: string | null;
    /** Texts another check already names ("Add section" samples, made-up testimonials). */
    reported: (text: string) => boolean;
    placeOf: (
      page: SiteConfig['pages'][number],
      section: SiteConfig['pages'][number]['sections'][number],
    ) => string;
  },
): SiteFinding[] {
  const b = config.business;
  const texts: SiteText[] = [];
  const links: { target: string; where: string }[] = [];
  const findings: SiteFinding[] = [];

  if (b.tagline) texts.push({ text: b.tagline, where: 'Business details', key: 'tagline' });
  for (const t of readable([config.navigation.items.map((i) => i.label), config.navigation.cta?.label ?? '']))
    texts.push({ ...t, where: 'Navigation' });
  for (const i of config.navigation.items) links.push({ target: i.target, where: 'Navigation' });
  if (config.navigation.cta)
    for (const target of linkTargets(config.navigation.cta)) links.push({ target, where: 'Navigation' });
  for (const page of config.pages) {
    const seoAt = `${page.title} > Page settings`;
    if (page.seo?.title) texts.push({ text: page.seo.title, where: seoAt, key: 'seo.title' });
    if (page.seo?.description)
      texts.push({ text: page.seo.description, where: seoAt, key: 'seo.description' });
    for (const section of page.sections) {
      if (!section.visible) continue;
      const where = options.placeOf(page, section);
      for (const t of readable(section.props)) texts.push({ ...t, where, section: section.type });
      for (const target of linkTargets(section.props)) links.push({ target, where });
    }
  }

  // The same thing twice in one section is one finding.
  const seen = new Set<string>();
  const add = (rule: SiteCheckRule, where: string, about: string, message: string) => {
    const id = JSON.stringify([rule, where, about]);
    if (seen.has(id)) return;
    seen.add(id);
    findings.push({ rule, where, message });
  };

  // ---- what every local listing needs
  if (!b.phone)
    add(
      'business-details',
      'Business details',
      'phone',
      'There is no phone number. Customers and Google look for it; add it in Business details.',
    );
  if (!b.address?.line1 || !b.address.city)
    add(
      'business-details',
      'Business details',
      'address',
      'The address is missing or not complete (street and city). Google shows local businesses with their address; add it if customers may visit.',
    );

  // ---- phone
  const own = new Set([b.phone, b.whatsapp].filter((v): v is string => Boolean(v)).map(phoneKey));
  const otherPhone = (value: string, where: string, link: boolean) => {
    if (own.has(phoneKey(value))) return;
    add(
      'other-phone',
      where,
      phoneKey(value),
      `${link ? 'A link opens' : 'The text shows'} the number ${value}, which is not in Business details. Correct it, or keep it if it is really another line or branch.`,
    );
  };
  for (const { text, where } of texts) for (const p of findPhones(text)) otherPhone(p, where, false);
  for (const { target, where } of links) {
    const p = linkedPhone(target);
    if (p) otherPhone(p, where, true);
  }

  // ---- name (people's names in testimonials and the team are not the business)
  const demo = demoNamePattern(config, options.demoName);
  for (const { text, where, key, section } of texts) {
    if ((section === 'testimonials' && key === 'author') || (section === 'team' && key === 'name')) continue;
    // Search texts with the sample name are the job of the demo-seo check (it blocks Live).
    const sample = demo && !key.startsWith('seo.') ? new RegExp(demo.source, 'iu').exec(text) : null;
    const whole =
      sample &&
      !/[\p{L}\p{N}]$/u.test(text.slice(0, sample.index)) &&
      !/^[\p{L}\p{N}]/u.test(text.slice(sample.index + sample[0].length));
    if (whole) {
      add(
        'other-name',
        where,
        'sample',
        `The text still names the template's sample business "${sample[0]}". Write "${short(b.name)}" instead.`,
      );
      continue;
    }
    const variant = findNameVariant(text, b.name);
    if (variant)
      add(
        'other-name',
        where,
        variant.toLowerCase(),
        `The text says "${short(variant)}", but the business is called "${short(b.name)}". Write the name the same way everywhere.`,
      );
  }

  // ---- address
  const pin = b.address?.postalCode?.replace(/\s/g, '') ?? '';
  if (/^[1-9]\d{5}$/.test(pin))
    for (const { text, where } of texts)
      for (const other of findPinCodes(text, [b.address?.city, b.address?.state]))
        if (other !== pin)
          add(
            'other-address',
            where,
            other,
            `The text shows the PIN code ${other}, but Business details say ${pin}. Correct the wrong one, or keep it if it is really another branch.`,
          );

  // ---- wording
  for (const { text, where, key, section } of texts) {
    const max =
      section === 'hero'
        ? SITE_CHECK_LIMITS.heroHeadline
        : section === 'cta-banner'
          ? SITE_CHECK_LIMITS.bannerHeadline
          : 0;
    const length = [...text.trim()].length;
    if (max && key === 'headline' && length > max)
      add(
        'headline-length',
        where,
        text,
        `The headline has ${length} characters and fills much of a phone screen. Aim for ${max} or fewer.`,
      );
    if (options.reported(text)) continue;
    const unfinished = findUnfinishedText(text);
    if (unfinished)
      add(
        'placeholder-text',
        where,
        unfinished.toLowerCase(),
        `"${short(unfinished)}" looks like text that was never finished. Write the business's own.`,
      );
    // A customer's own words are an opinion, not a claim of the business.
    const claim = section === 'testimonials' ? null : findClaim(text);
    if (claim)
      add(
        'claim-risk',
        where,
        claim.toLowerCase(),
        `"${short(claim)}" is a strong promise. Keep it only if the business can prove it; otherwise say it more simply.`,
      );
  }
  return findings;
}
