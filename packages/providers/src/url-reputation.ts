/**
 * P3 S10b (FR-ABU-02; plan approved by the Owner 2026-12-23): URL reputation for the links of a site about to go
 * Live, through Google Web Risk (the commercial successor of Safe Browsing v4, which is non-commercial only).
 *
 * Off until the Owner sets up a Google Cloud project and `WEB_RISK_API_KEY` (100,000 lookups a month free, then
 * $0.50 per 1,000; a billing account is likely needed). Off, `loadUrlReputation` returns null and publishing skips the
 * check (recorded in the gap register, DG-45).
 *
 * Each URL is one `uris.search` lookup for MALWARE, SOCIAL_ENGINEERING and UNWANTED_SOFTWARE. At most 50 URLs per
 * publish, 5 s per lookup. A lookup that fails (network, quota) is reported as unchecked, never as safe or unsafe:
 * the caller decides (publishing logs it and lets the publish through, so an outage at Google never blocks users).
 */
export interface UrlVerdict {
  url: string;
  /** Web Risk threat types; empty when the URL is not listed. */
  threats: string[];
}

export interface UrlReputationResult {
  flagged: UrlVerdict[];
  /** URLs that could not be checked (errors, timeouts, over the per-publish cap). */
  unchecked: string[];
}

export interface UrlReputation {
  check(urls: readonly string[]): Promise<UrlReputationResult>;
}

export const URL_REPUTATION_LIMITS = { perPublish: 50, timeoutMs: 5_000 } as const;

const THREAT_TYPES = ['MALWARE', 'SOCIAL_ENGINEERING', 'UNWANTED_SOFTWARE'] as const;

export function createWebRiskReputation(options: {
  apiKey: string;
  fetch?: typeof fetch;
  endpoint?: string;
}): UrlReputation {
  const doFetch = options.fetch ?? fetch;
  const endpoint = options.endpoint ?? 'https://webrisk.googleapis.com/v1/uris:search';
  return {
    async check(urls) {
      const unique = [...new Set(urls)];
      const toCheck = unique.slice(0, URL_REPUTATION_LIMITS.perPublish);
      const unchecked = unique.slice(URL_REPUTATION_LIMITS.perPublish);
      const flagged: UrlVerdict[] = [];
      await Promise.all(
        toCheck.map(async (url) => {
          const query = new URLSearchParams({ uri: url, key: options.apiKey });
          for (const type of THREAT_TYPES) query.append('threatTypes', type);
          try {
            const response = await doFetch(`${endpoint}?${query.toString()}`, {
              signal: AbortSignal.timeout(URL_REPUTATION_LIMITS.timeoutMs),
            });
            if (!response.ok) {
              unchecked.push(url);
              return;
            }
            const body = (await response.json()) as { threat?: { threatTypes?: unknown } };
            const threats = Array.isArray(body.threat?.threatTypes)
              ? body.threat.threatTypes.filter((t): t is string => typeof t === 'string')
              : [];
            if (threats.length) flagged.push({ url, threats });
          } catch {
            unchecked.push(url);
          }
        }),
      );
      return { flagged, unchecked };
    },
  };
}

/** null when `WEB_RISK_API_KEY` is not set (the check is off). */
export function loadUrlReputation(
  env: Record<string, string | undefined> = process.env,
): UrlReputation | null {
  const apiKey = env.WEB_RISK_API_KEY?.trim();
  return apiKey ? createWebRiskReputation({ apiKey }) : null;
}
