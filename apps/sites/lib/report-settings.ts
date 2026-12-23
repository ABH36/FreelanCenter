/**
 * P3 S10a: Cloudflare Turnstile on the "Report abuse" form. Both keys set: on. Neither: off (the form keeps its rate
 * limits, honeypot and the database cap). Only one: a configuration error, reported once, and the form stays off
 * Turnstile rather than refusing every report.
 */
import type { TurnstileSettings } from './report';
import { logger } from './runtime';

let warned = false;

export function reportTurnstile(
  env: Record<string, string | undefined> = process.env,
): TurnstileSettings | null {
  const siteKey = env.REPORT_TURNSTILE_SITE_KEY?.trim() ?? '';
  const secret = env.REPORT_TURNSTILE_SECRET?.trim() ?? '';
  if (siteKey && secret) return { siteKey, secret };
  if ((siteKey || secret) && !warned) {
    warned = true;
    logger.warn('sites.report.turnstile_half_configured');
  }
  return null;
}
