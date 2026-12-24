/**
 * P3 S10b (FR-ABU-02; plan approved by the Owner 2026-12-23): the anti-phishing brand-name check.
 *
 * A Live site whose business name or address uses the name of a bank, a payment service or a government service is
 * the shape of a phishing page, so its Live publishing waits for a platform review (a system abuse report; a platform
 * admin who dismisses it clears the project). Only those brands are listed: common words that are also everyday
 * business names ("Apple", "Amazon") are left out on purpose, so a real bakery is never held back.
 *
 * Matching is by whole word, case and punctuation ignored, on the business name and on each address label
 * ("sbi-netbanking.example" matches "sbi"; "sbinder" does not).
 */
export const BRAND_TERMS: readonly string[] = [
  // Banks
  'sbi',
  'state bank of india',
  'hdfc',
  'icici',
  'axis bank',
  'kotak',
  'pnb',
  'punjab national bank',
  'bank of baroda',
  'canara bank',
  'union bank of india',
  'yes bank',
  'idfc first',
  'indusind',
  // Payments
  'paytm',
  'phonepe',
  'gpay',
  'google pay',
  'paypal',
  'upi',
  'npci',
  'razorpay',
  'mobikwik',
  // Government and regulators
  'rbi',
  'reserve bank of india',
  'aadhaar',
  'uidai',
  'income tax',
  'incometax',
  'epfo',
  'irctc',
  'lic',
  'gst portal',
  'digilocker',
  'passport seva',
];

const normalise = (text: string) =>
  ` ${text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()} `;

const TERMS = BRAND_TERMS.map((term) => ({ term, padded: normalise(term) }));

/** The first listed brand that appears as whole words in any of the texts, or null. */
export function findBrandName(texts: ReadonlyArray<string | null | undefined>): string | null {
  for (const text of texts) {
    if (!text) continue;
    const haystack = normalise(text);
    for (const { term, padded } of TERMS) if (haystack.includes(padded)) return term;
  }
  return null;
}

/** The texts the check reads: the business name and the labels of the site's addresses (not the shared domain). */
export function brandTexts(businessName: string, hostnames: readonly string[]): string[] {
  return [businessName, ...hostnames.map((host) => host.split('.')[0] ?? '')];
}
