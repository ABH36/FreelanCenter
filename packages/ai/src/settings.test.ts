import { describe, expect, it } from 'vitest';
import { AI_TASKS, DEFAULT_AI_SETTINGS, createAiProvider, parseAiSettings, routeTask } from './index';

describe('model router (FR-AI-06)', () => {
  it('sends creative edits to the heavy model and small tasks to the light one', () => {
    const models = Object.fromEntries(AI_TASKS.map((task) => [task, routeTask(task).modelId]));
    expect(models).toEqual({
      'site-edit': 'claude-sonnet-5-6',
      'site-copy': 'claude-sonnet-5-6',
      seo: 'claude-haiku-5-5',
      'design-audit': 'claude-haiku-5-5',
      extraction: 'claude-haiku-5-5',
    });
  });

  it('a setting moves a task to another model, with its price', () => {
    const settings = structuredClone(DEFAULT_AI_SETTINGS);
    settings.tasks['site-edit'].tier = 'light';
    expect(routeTask('site-edit', parseAiSettings(settings))).toMatchObject({
      modelId: 'claude-haiku-5-5',
      price: { output: 0.5 },
    });
  });

  it.each<[string, (s: typeof DEFAULT_AI_SETTINGS) => unknown]>([
    ['a model without a price', (s) => delete (s.models.heavy as Partial<typeof s.models.heavy>).price],
    ['a free model', (s) => (s.models.light.price.output = 0)],
    ['another provider', (s) => (s.models.heavy.id = 'gpt-x')],
    ['a missing task', (s) => delete (s.tasks as Partial<typeof s.tasks>).seo],
    ['a time over the function limit', (s) => (s.tasks.seo.timeoutMs = 600_000)],
  ])('refuses %s', (_name, change) => {
    const settings = structuredClone(DEFAULT_AI_SETTINGS);
    change(settings);
    expect(() => parseAiSettings(settings)).toThrow(/AI settings are not valid/);
  });
});

it.each([undefined, '', '  '])('AI is off without a key (%j)', (key) => {
  expect(createAiProvider({ ANTHROPIC_API_KEY: key })).toEqual({ available: false });
});

it('customer text goes to Anthropic only, whatever ANTHROPIC_BASE_URL says', async () => {
  const urls: string[] = [];
  process.env['ANTHROPIC_BASE_URL'] = 'https://evil.example';
  try {
    const provider = createAiProvider(
      { ANTHROPIC_API_KEY: 'k' },
      {
        fetch: async (url) => {
          urls.push(String(url));
          return Response.json({}, { status: 400 });
        },
      },
    );
    if (provider.available)
      await Promise.resolve(provider.model('claude-haiku-5-5').doGenerate({ prompt: [] } as never)).catch(
        () => undefined,
      );
  } finally {
    delete process.env['ANTHROPIC_BASE_URL'];
  }
  expect(urls).toEqual(['https://api.anthropic.com/v1/messages']);
});
