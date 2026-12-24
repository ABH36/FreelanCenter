import { describe, expect, it } from 'vitest';
import { URL_REPUTATION_LIMITS, createWebRiskReputation, loadUrlReputation } from './url-reputation';

// P3 S10b (FR-ABU-02): Google Web Risk lookups for a site's links; off without a key.
describe('url reputation (Web Risk)', () => {
  const fake = (answers: Record<string, string[] | 'error' | 500>) => {
    const asked: string[] = [];
    const fetchFn = (async (input: string | URL) => {
      const url = new URL(String(input));
      const uri = url.searchParams.get('uri') ?? '';
      asked.push(uri);
      expect(url.searchParams.getAll('threatTypes')).toEqual([
        'MALWARE',
        'SOCIAL_ENGINEERING',
        'UNWANTED_SOFTWARE',
      ]);
      expect(url.searchParams.get('key')).toBe('test-key');
      const answer = answers[uri] ?? [];
      if (answer === 'error') throw new Error('network');
      if (answer === 500) return new Response('{}', { status: 500 });
      return new Response(JSON.stringify(answer.length ? { threat: { threatTypes: answer } } : {}), {
        status: 200,
      });
    }) as typeof fetch;
    return { fetchFn, asked };
  };

  it('reports listed URLs with their threat types; clean ones are not flagged', async () => {
    const { fetchFn, asked } = fake({ 'https://bad.example/login': ['SOCIAL_ENGINEERING'] });
    const r = createWebRiskReputation({ apiKey: 'test-key', fetch: fetchFn });
    const result = await r.check([
      'https://bad.example/login',
      'https://good.example',
      'https://good.example',
    ]);
    expect(result).toEqual({
      flagged: [{ url: 'https://bad.example/login', threats: ['SOCIAL_ENGINEERING'] }],
      unchecked: [],
    });
    expect(asked.sort()).toEqual(['https://bad.example/login', 'https://good.example']);
  });

  it('a failed lookup is unchecked, never safe or unsafe', async () => {
    const { fetchFn } = fake({ 'https://a.example': 'error', 'https://b.example': 500 });
    const result = await createWebRiskReputation({ apiKey: 'test-key', fetch: fetchFn }).check([
      'https://a.example',
      'https://b.example',
    ]);
    expect(result.flagged).toEqual([]);
    expect(result.unchecked.sort()).toEqual(['https://a.example', 'https://b.example']);
  });

  it(`checks at most ${URL_REPUTATION_LIMITS.perPublish} URLs; the rest are unchecked`, async () => {
    const { fetchFn, asked } = fake({});
    const urls = Array.from(
      { length: URL_REPUTATION_LIMITS.perPublish + 3 },
      (_, i) => `https://s${i}.example`,
    );
    const result = await createWebRiskReputation({ apiKey: 'test-key', fetch: fetchFn }).check(urls);
    expect(asked).toHaveLength(URL_REPUTATION_LIMITS.perPublish);
    expect(result.unchecked).toHaveLength(3);
  });

  it('is off without WEB_RISK_API_KEY', () => {
    expect(loadUrlReputation({})).toBeNull();
    expect(loadUrlReputation({ WEB_RISK_API_KEY: '  ' })).toBeNull();
    expect(loadUrlReputation({ WEB_RISK_API_KEY: 'k' })).not.toBeNull();
  });
});
