/**
 * The schema the MODEL sees ("wire" form) and its deterministic conversion to the product's `PatchOperation[]`.
 *
 * Why not send `patchSchema` itself: `updateSection.props` is an open record there, and Claude's structured output
 * returns `{}` for a record (it can only fill listed keys). Two forms exist until the live test (DG-07) picks one:
 *   typed  every block's props are spelled out; optional fields are required-but-nullable (nulls are dropped here)
 *   json   props travel as a JSON string; a small schema, but nothing constrains the props until our own validation
 * Either way the answer is untrusted: `toOperations` + `applyPatch` (whole-config validation) decide.
 */
import {
  BLOCKS,
  BLOCK_TYPES,
  CATEGORIES,
  themeSchema,
  type PatchOperation,
  type SiteConfig,
} from '@platform/schema';
import { z } from 'zod';

export type WireForm = 'typed' | 'json';
type Json = Record<string, unknown>;

const NULL = { type: 'null' };
const nullable = (schema: unknown) => ({ anyOf: [schema, NULL] });
const STRING = { type: 'string' };
const ID = { type: 'string', description: 'lowercase letters, digits and hyphens, at most 40 characters' };

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Every property required; the ones that were optional may be null. Works on Zod's JSON Schema output. */
function requireAll(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(requireAll);
  if (!isObject(node)) return node;
  const out: Json = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === 'properties' && isObject(value)) {
      const required = new Set(Array.isArray(node['required']) ? (node['required'] as string[]) : []);
      out[key] = Object.fromEntries(
        Object.entries(value).map(([name, child]) => [
          name,
          required.has(name) ? requireAll(child) : nullable(requireAll(child)),
        ]),
      );
      out['required'] = Object.keys(value);
    } else if (key === 'oneOf') {
      out['anyOf'] = requireAll(value);
    } else if (key !== 'required' && key !== '$schema') {
      out[key] = requireAll(value);
    }
  }
  return out;
}

// `output` side: requiredShortText is a pipe whose length limit is only visible there.
const fromZod = (schema: z.ZodType) =>
  requireAll(z.toJSONSchema(schema, { io: 'output', unrepresentable: 'any' }));

const object = (properties: Json) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
const literal = (value: string) => ({ type: 'string', const: value });

function contentSchema(form: WireForm): unknown {
  if (form === 'json') {
    return object({
      type: { type: 'string', enum: BLOCK_TYPES },
      variant: nullable(STRING),
      visible: nullable({ type: 'boolean' }),
      propsJson: {
        type: 'string',
        description: 'the complete props of the section as a JSON object, in the shape given for its type',
      },
    });
  }
  return {
    anyOf: BLOCK_TYPES.map((type) =>
      object({
        type: literal(type),
        variant: nullable({ type: 'string', enum: [...BLOCKS[type].variants] }),
        visible: nullable({ type: 'boolean' }),
        props: fromZod(BLOCKS[type].props),
      }),
    ),
  };
}

const themePatch = z.strictObject({
  colors: themeSchema.shape.colors.partial().optional(),
  typography: themeSchema.shape.typography.partial().optional(),
  radius: themeSchema.shape.radius.optional(),
  spacing: themeSchema.shape.spacing.optional(),
  buttons: themeSchema.shape.buttons.partial().optional(),
  motionPreset: themeSchema.shape.motion.shape.preset.optional(),
});

export function wireSchema(form: WireForm): Json {
  const content = { $ref: '#/$defs/content' };
  const index = nullable({ type: 'integer', description: 'position from 0; null puts it last' });
  const business = object({
    name: nullable(STRING),
    category: nullable({ type: 'string', enum: [...CATEGORIES] }),
    language: nullable({ type: 'string', enum: ['en', 'hi'] }),
    tagline: nullable({ type: 'string', description: 'at most 120 characters' }),
    phone: nullable(STRING),
    whatsapp: nullable(STRING),
    email: nullable(STRING),
    city: nullable(STRING),
  });
  const operations = [
    object({ op: literal('updateTheme'), theme: fromZod(themePatch) }),
    object({ op: literal('updateBusiness'), business }),
    object({
      op: literal('setPageSeo'),
      pageId: ID,
      title: nullable({ type: 'string', description: 'at most 70 characters' }),
      description: nullable({ type: 'string', description: 'at most 200 characters' }),
    }),
    object({ op: literal('replaceSectionContent'), sectionId: ID, content }),
    object({ op: literal('setSectionVisible'), sectionId: ID, visible: { type: 'boolean' } }),
    object({ op: literal('setSectionVariant'), sectionId: ID, variant: STRING }),
    object({ op: literal('addSection'), pageId: ID, index, newSectionId: ID, content }),
    object({ op: literal('removeSection'), sectionId: ID }),
    object({ op: literal('moveSection'), sectionId: ID, toIndex: { type: 'integer' } }),
    object({
      op: literal('addPage'),
      newPageId: ID,
      path: { type: 'string', description: 'such as /offers' },
      title: STRING,
      sections: { type: 'array', items: object({ newSectionId: ID, content }) },
    }),
    object({ op: literal('removePage'), pageId: ID }),
    object({ op: literal('noChange'), reason: STRING }),
  ];
  return {
    ...object({
      summary: { type: 'string', description: 'one plain sentence for the person, at most 200 characters' },
      operations: { type: 'array', items: { anyOf: operations } },
    }),
    $defs: { content: contentSchema(form) },
  };
}

/** Props of each block for the `json` form's prompt (the typed form carries them in the schema). */
export function blockPropsText(): string {
  return BLOCK_TYPES.map(
    (type) =>
      `${type} (variants: ${BLOCKS[type].variants.join(', ')}): ${JSON.stringify(
        z.toJSONSchema(BLOCKS[type].props, { io: 'output', unrepresentable: 'any' }),
      )}`,
  ).join('\n');
}

function dropNulls(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(dropNulls);
  if (!isObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, v]) => v !== null)
      .map(([k, v]) => [k, dropNulls(v)]),
  );
}

export type Conversion =
  | { ok: true; operations: PatchOperation[]; noChange: string | null; summary: string }
  | { ok: false; errors: string[] };

const str = (v: unknown) => (typeof v === 'string' ? v : '');

/**
 * Model answer → product operations. Builds plain data only: `applyPatch` is the validator. Rules the config schema
 * cannot know are enforced here: images must already be on the site, and the model may not write testimonials or team
 * members (invented people), only drop or keep existing ones.
 */
export function toOperations(answer: unknown, current: SiteConfig): Conversion {
  if (!isObject(answer) || !Array.isArray(answer['operations']) || answer['operations'].length === 0)
    return { ok: false, errors: ['The answer needs at least one operation.'] };
  const errors: string[] = [];
  const operations: unknown[] = [];
  let noChange: string | null = null;
  const sections = new Map(current.pages.flatMap((p) => p.sections.map((s) => [s.id, s] as const)));
  const currentJson = JSON.stringify(current);
  const people = new Set(
    [...sections.values()].flatMap((s) =>
      s.type === 'testimonials'
        ? s.props.items.map((i) => JSON.stringify([i.quote, i.author]))
        : s.type === 'team'
          ? s.props.members.map((m) => JSON.stringify([m.name, m.role]))
          : [],
    ),
  );

  const readContent = (raw: unknown, at: string) => {
    const content = isObject(raw) ? raw : {};
    let props = content['props'];
    if ('propsJson' in content) {
      try {
        props = JSON.parse(str(content['propsJson']));
      } catch {
        errors.push(`${at}: propsJson is not valid JSON.`);
        props = {};
      }
    }
    const clean = dropNulls(props);
    for (const [, id] of JSON.stringify(clean ?? {}).matchAll(/"assetId":"([^"]*)"/g))
      if (!currentJson.includes(`"assetId":"${id}"`))
        errors.push(`${at}: image "${id}" does not exist. Use an image already on the site, or no image.`);
    const type = str(content['type']);
    const list = isObject(clean) ? (type === 'team' ? clean['members'] : clean['items']) : undefined;
    if ((type === 'testimonials' || type === 'team') && Array.isArray(list))
      for (const item of list) {
        const i = isObject(item) ? item : {};
        const key = JSON.stringify(type === 'team' ? [i['name'], i['role']] : [i['quote'], i['author']]);
        if (!people.has(key))
          errors.push(`${at}: do not write testimonials or team members; the business adds real ones.`);
      }
    return {
      type,
      variant: content['variant'] ?? undefined,
      visible: content['visible'] ?? undefined,
      props: clean as Record<string, unknown>,
    };
  };
  const newSection = (id: unknown, raw: unknown, at: string) => {
    const { type, variant, visible, props } = readContent(raw, at);
    const fallback = Object.hasOwn(BLOCKS, type) ? BLOCKS[type as keyof typeof BLOCKS].variants[0] : '';
    return { id, type, variant: variant ?? fallback, visible: visible ?? true, props };
  };

  for (const [n, raw] of answer['operations'].entries()) {
    const at = `operation ${n + 1}`;
    const op = isObject(raw) ? raw : {};
    switch (op['op']) {
      case 'updateTheme': {
        const { motionPreset, ...theme } = dropNulls(isObject(op['theme']) ? op['theme'] : {}) as Json;
        operations.push({
          op: 'updateTheme',
          value: { ...theme, ...(motionPreset ? { motion: { preset: motionPreset } } : {}) },
        });
        break;
      }
      case 'updateBusiness': {
        const { city, ...rest } = dropNulls(isObject(op['business']) ? op['business'] : {}) as Json;
        operations.push({ op: 'updateBusiness', value: { ...rest, ...(city ? { address: { city } } : {}) } });
        break;
      }
      case 'setPageSeo': {
        // `updatePage.seo` fills defaults, so start from the page's own values and keep its noindex.
        const seo = current.pages.find((p) => p.id === op['pageId'])?.seo;
        operations.push({
          op: 'updatePage',
          pageId: op['pageId'],
          seo: {
            ...seo,
            ...(dropNulls({ title: op['title'], description: op['description'] }) as Json),
          },
        });
        break;
      }
      case 'replaceSectionContent': {
        const content = readContent(op['content'], at);
        const existing = sections.get(str(op['sectionId']));
        if (existing && existing.type !== content.type)
          errors.push(`${at}: section "${existing.id}" is of type ${existing.type}, not ${content.type}.`);
        operations.push({
          op: 'updateSection',
          sectionId: op['sectionId'],
          ...(dropNulls({
            variant: content.variant ?? null,
            visible: content.visible ?? null,
            props: content.props,
          }) as Json),
        });
        break;
      }
      case 'setSectionVisible':
        operations.push({ op: 'updateSection', sectionId: op['sectionId'], visible: op['visible'] });
        break;
      case 'setSectionVariant':
        operations.push({ op: 'updateSection', sectionId: op['sectionId'], variant: op['variant'] });
        break;
      case 'addSection':
        operations.push({
          op: 'addSection',
          pageId: op['pageId'],
          ...(op['index'] === null || op['index'] === undefined ? {} : { index: op['index'] }),
          section: newSection(op['newSectionId'], op['content'], at),
        });
        break;
      case 'removeSection':
        operations.push({ op: 'removeSection', sectionId: op['sectionId'] });
        break;
      case 'moveSection':
        operations.push({ op: 'moveSection', sectionId: op['sectionId'], toIndex: op['toIndex'] });
        break;
      case 'addPage':
        operations.push({
          op: 'addPage',
          page: {
            id: op['newPageId'],
            path: op['path'],
            title: op['title'],
            sections: (Array.isArray(op['sections']) ? op['sections'] : []).map((s: unknown) =>
              newSection(isObject(s) ? s['newSectionId'] : '', isObject(s) ? s['content'] : null, at),
            ),
          },
        });
        break;
      case 'removePage':
        operations.push({ op: 'removePage', pageId: op['pageId'] });
        break;
      case 'noChange':
        noChange = str(op['reason']) || 'No change';
        break;
      default:
        errors.push(`${at}: unknown operation.`);
    }
  }
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, operations: operations as PatchOperation[], noChange, summary: str(answer['summary']) };
}
