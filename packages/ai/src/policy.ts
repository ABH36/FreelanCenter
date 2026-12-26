/**
 * Rules for an AI proposal that a valid SiteConfig cannot express. The prompt asks for the same things, but a model can
 * be wrong or be steered by text planted in a site, so code decides.
 */
import type { PatchOperation, SiteConfig } from '@platform/schema';

/** The whole site, or only the sections the member selected. */
export type EditScope = { readonly sectionIds: readonly string[] } | null;

export function scopeProblems(operations: readonly PatchOperation[], scope: EditScope): string[] {
  if (!scope) return [];
  const allowed = new Set(scope.sectionIds);
  return operations.flatMap((op, n) =>
    op.op === 'updateSection' && allowed.has(op.sectionId)
      ? []
      : [`operation ${n + 1}: only these sections may change: ${scope.sectionIds.join(', ')}.`],
  );
}

const URL_LIKE = /^(https?|tel|mailto):/i;
const EMAIL = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;
/** Indian mobile numbers as people write them; other long numbers in text are left alone. */
const MOBILE = /(?<!\d)(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}(?!\d)/g;

/** ASCII digits only; Devanagari digits count as digits. */
const digits = (value: string) =>
  value.replace(/[\u0966-\u096F]/g, (d) => String(d.charCodeAt(0) - 0x0966)).replace(/\D/g, '');
const lastTen = (value: string) => digits(value).slice(-10);

interface Contacts {
  /** Where a link leads or which number the business block holds: the parts a visitor acts on. */
  hosts: Set<string>;
  numbers: Set<string>;
  emails: Set<string>;
  /** The same, as mentioned in running text. */
  textNumbers: Set<string>;
  textEmails: Set<string>;
}

function readLink(value: string, into: Contacts) {
  if (/^tel:/i.test(value)) return void into.numbers.add(lastTen(value));
  if (/^mailto:/i.test(value)) {
    // `?cc=` and `?bcc=` would add recipients unseen, so every address in the link counts.
    let whole = value.slice(7);
    try {
      whole = decodeURIComponent(whole);
    } catch {
      // A broken escape stays as written.
    }
    for (const [address] of whole.matchAll(EMAIL)) into.emails.add(address.toLowerCase());
    return;
  }
  if (!URL.canParse(value)) return;
  const url = new URL(value);
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  const number = digits(url.pathname + url.search);
  if ((host === 'wa.me' || host.endsWith('whatsapp.com')) && number.length >= 8)
    into.numbers.add(number.slice(-10));
  else into.hosts.add(host);
}

export function contactsOf(config: SiteConfig): Contacts {
  const found: Contacts = {
    hosts: new Set(),
    numbers: new Set(),
    emails: new Set(),
    textNumbers: new Set(),
    textEmails: new Set(),
  };
  const { phone, whatsapp, email } = config.business;
  for (const number of [phone, whatsapp]) if (number) found.numbers.add(lastTen(number));
  if (email) found.emails.add(email.toLowerCase());
  const walk = (value: unknown, key: string) => {
    if (Array.isArray(value)) for (const item of value) walk(item, key);
    else if (typeof value === 'object' && value !== null)
      for (const [name, child] of Object.entries(value)) walk(child, name);
    else if (typeof value === 'string' && !['id', 'assetId'].includes(key)) {
      if (URL_LIKE.test(value) && !/\s/.test(value)) return readLink(value, found);
      for (const [number] of value.matchAll(MOBILE)) found.textNumbers.add(lastTen(number));
      for (const [address] of value.matchAll(EMAIL)) found.textEmails.add(address.toLowerCase());
    }
  };
  walk(config, '');
  return found;
}

/**
 * New link targets, phone numbers and e-mail addresses must come from the member's own request. One that only appears
 * in the site's text does not count for a link: that is how a planted instruction would redirect visitors.
 */
export function contactProblems(before: SiteConfig, after: SiteConfig, request: string): string[] {
  const known = contactsOf(before);
  const next = contactsOf(after);
  const asked = request.toLowerCase();
  const askedDigits = digits(request);
  const askedWords = new Set(asked.split(/[^a-z0-9-]+/));
  const problems: string[] = [];

  for (const host of next.hosts) {
    // "link our Instagram" names instagram.com well enough.
    const name = host.split('.').at(-2) ?? host;
    if (!known.hosts.has(host) && !asked.includes(host) && !(name.length >= 4 && askedWords.has(name)))
      problems.push(`The link to ${host} is neither on the site nor in the request.`);
  }
  const newNumbers = [
    ...[...next.numbers].filter((n) => !known.numbers.has(n)),
    ...[...next.textNumbers].filter((n) => !known.textNumbers.has(n) && !known.numbers.has(n)),
  ];
  if (newNumbers.some((n) => n !== '' && !askedDigits.includes(n)))
    problems.push('A phone number is neither on the site nor in the request.');
  const newEmails = [
    ...[...next.emails].filter((e) => !known.emails.has(e)),
    ...[...next.textEmails].filter((e) => !known.textEmails.has(e) && !known.emails.has(e)),
  ];
  if (newEmails.some((e) => !asked.includes(e)))
    problems.push('An e-mail address is neither on the site nor in the request.');
  return problems;
}
