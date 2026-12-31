/**
 * DG-64: one name for a section wherever it is listed (the editor's menu, the checks before publishing, pinned
 * comments, the comparison of versions). The kind alone is enough while a page has one section of it. When it has
 * more, the heading tells them apart: "Pricing (Skin and nails)". Without a heading, or with the same one, the
 * place among the sections of that kind does: "Pricing 2". Shared by the server and the browser.
 */
interface NamedSection {
  id: string;
  type: string;
  props?: unknown;
}

const LONGEST_HEADING = 40;

/** `cta-banner` → "Call-to-action banner", `pricing` → "Pricing". */
export function sectionTypeName(type: string): string {
  if (type === 'cta-banner') return 'Call-to-action banner';
  return `${type.charAt(0).toUpperCase()}${type.slice(1)}`;
}

function headingOf(section: NamedSection): string {
  const heading = (section.props as { heading?: unknown } | undefined)?.heading;
  if (typeof heading !== 'string') return '';
  const chars = Array.from(heading.trim().replace(/\s+/g, ' '));
  return chars.length > LONGEST_HEADING
    ? `${chars
        .slice(0, LONGEST_HEADING - 1)
        .join('')
        .trimEnd()}…`
    : chars.join('');
}

/** `sections` are all sections of the page, hidden ones too, so a name does not change when one is hidden. */
export function sectionName(section: NamedSection, sections: readonly NamedSection[]): string {
  const name = sectionTypeName(section.type);
  const alike = sections.filter((s) => s.type === section.type);
  if (alike.length < 2) return name;
  const heading = headingOf(section);
  const own = heading.toLowerCase();
  if (own && alike.filter((s) => headingOf(s).toLowerCase() === own).length === 1)
    return `${name} (${heading})`;
  return `${name} ${alike.findIndex((s) => s.id === section.id) + 1}`;
}
