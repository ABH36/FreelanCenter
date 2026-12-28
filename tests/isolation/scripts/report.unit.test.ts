import { describe, expect, it } from 'vitest';
import { judge, notGreen, readRun, type VitestJson } from './report';

type File = VitestJson['testResults'][number];
const file = (name: string, statuses: string[], over: Partial<File> = {}): File => ({
  name: `C:/repo/tests/isolation/src/${name}`,
  status: statuses.includes('failed') ? 'failed' : 'passed',
  assertionResults: statuses.map((status, i) => ({ fullName: `${name} test ${i + 1}`, status })),
  ...over,
});
const report = (...testResults: File[]): VitestJson => ({
  success: testResults.every((f) => f.status === 'passed'),
  testResults,
});
/** The run of 2026-12-28: the setup of a file failed, so its tests were skipped and none failed. */
const brokenSetup = report(
  file('actions.test.ts', ['passed', 'passed']),
  file('matrix.test.ts', ['skipped', 'skipped', 'skipped'], {
    status: 'failed',
    message: 'isolation: no AI credits reserved (platform_limit)\n    at factories.ts:86',
  }),
);

describe('a green suite', () => {
  it('is one where every test ran and passed', () => {
    const run = readRun(report(file('a.test.ts', ['passed', 'passed']), file('b.test.ts', ['passed'])));
    expect(run).toEqual({ ran: 3, failed: [], incomplete: [] });
    expect(notGreen(run, 3)).toEqual([]);
  });

  it('is not one whose setup failed; the reason is named', () => {
    expect(notGreen(readRun(brokenSetup))).toEqual([
      'matrix.test.ts: 3 not run (isolation: no AI credits reserved (platform_limit))',
    ]);
  });

  it.each([
    ['a failed test', report(file('a.test.ts', ['passed', 'failed']))],
    ['a skipped test in a file that passed', report(file('a.test.ts', ['passed', 'skipped']))],
    ['a test marked todo', report(file('a.test.ts', ['passed', 'todo']))],
    [
      'a file that did not load',
      report(file('a.test.ts', ['passed']), file('b.test.ts', [], { status: 'failed' })),
    ],
    ['no test at all', report()],
    ['an error outside the tests', { ...report(file('a.test.ts', ['passed'])), success: false }],
  ])('is not one with %s', (_, json) => {
    expect(notGreen(readRun(json))).not.toEqual([]);
  });

  it('is not one with fewer tests than the first run', () => {
    expect(notGreen(readRun(report(file('a.test.ts', ['passed']))), 2)).toEqual(['1 tests ran, 2 expected']);
  });
});

describe('a mutation', () => {
  it('is killed when every named test failed', () => {
    const run = readRun(report(file('a.test.ts', ['failed', 'failed', 'passed'])));
    expect(judge(['a.test.ts test 1', 'a.test.ts test 2'], run, 3)).toEqual({
      verdict: 'KILLED',
      missed: [],
    });
  });

  it('survived when the whole suite ran and a named test did not fail', () => {
    const run = readRun(report(file('a.test.ts', ['failed', 'passed'])));
    expect(judge(['a.test.ts test 1', 'a.test.ts test 2'], run, 2)).toEqual({
      verdict: 'SURVIVED',
      missed: ['a.test.ts test 2'],
    });
  });

  it('is not tested when part of the suite did not run', () => {
    expect(judge(['matrix.test.ts test 1'], readRun(brokenSetup), 5).verdict).toBe('NOT TESTED');
    expect(judge(['b'], readRun(report(file('a.test.ts', ['passed']))), 2).verdict).toBe('NOT TESTED');
  });

  it('is killed by its named test even when another file broke', () => {
    const run = readRun(
      report(file('a.test.ts', ['failed']), file('b.test.ts', ['skipped'], { status: 'failed' })),
    );
    expect(judge(['a.test.ts test 1'], run, 2).verdict).toBe('KILLED');
  });
});
