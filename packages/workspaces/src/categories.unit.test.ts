import { describe, expect, it } from 'vitest';
import { CATEGORIES } from '@platform/schema';
import { PROJECT_CATEGORIES, siteCategory, siteCategoryLabel } from './categories';

describe('project and site categories (DG-49)', () => {
  it('every project category has its own site category, and none is left over', () => {
    const mapped = Object.keys(PROJECT_CATEGORIES).map(siteCategory);
    expect([...mapped].sort()).toEqual([...CATEGORIES].sort());
    expect(siteCategory('wedding_event')).toBe('wedding-event');
    expect(siteCategory('real_estate')).toBe('real-estate');
  });

  it('nothing chosen, or an unknown value, is no category', () => {
    for (const value of [null, undefined, '', 'spaceship']) expect(siteCategory(value)).toBeNull();
  });

  it('every site category has a name for people', () => {
    expect(CATEGORIES.map(siteCategoryLabel).sort()).toEqual(Object.values(PROJECT_CATEGORIES).sort());
    expect(siteCategoryLabel('spaceship')).toBe('spaceship');
  });
});
