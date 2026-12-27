/**
 * Business categories (FR-TPL-08). A project stores its category with "_" (`wedding_event`, since P1), a site and a
 * template with "-" (`wedding-event`, SiteConfig since P2). Compare or copy one to the other only through
 * `siteCategory`: DG-49 found that a wedding project never got the wedding template recommended.
 */
import { CATEGORIES, type Category } from '@platform/schema';

export const PROJECT_CATEGORIES = {
  gym: 'Gym',
  taxi: 'Taxi',
  wedding_event: 'Wedding / event',
  distributor: 'Distributor',
  salon: 'Salon',
  clinic: 'Clinic',
  restaurant: 'Restaurant',
  coaching: 'Coaching',
  real_estate: 'Real estate',
  generic: 'Other',
} as const;
export type ProjectCategory = keyof typeof PROJECT_CATEGORIES;

/** The site and template category of a project's category; null when it is not set (or not one we know). */
export function siteCategory(projectCategory: string | null | undefined): Category | null {
  const key = projectCategory?.replaceAll('_', '-');
  return CATEGORIES.find((c) => c === key) ?? null;
}

/** The name people see for a site or template category. */
export function siteCategoryLabel(category: string): string {
  const found = Object.entries(PROJECT_CATEGORIES).find(([key]) => siteCategory(key) === category);
  return found ? found[1] : category;
}
