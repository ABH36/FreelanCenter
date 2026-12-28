/**
 * What the mutation check may conclude from one run of the isolation suite (DG-58). A test that did not run proves
 * nothing: when the setup of a file fails, vitest marks its tests as skipped, not as failed, so counting failures alone
 * called a suite that never started "green".
 */

/** The part of vitest's JSON report that is read here. */
export interface VitestJson {
  success: boolean;
  testResults: Array<{
    name: string;
    status: string;
    message?: string;
    assertionResults: Array<{ fullName: string; status: string }>;
  }>;
}

export interface SuiteRun {
  /** Tests that ran and passed or failed. */
  ran: number;
  /** Full names of the tests that failed. */
  failed: string[];
  /** Why the run is not complete: files that broke outside a test, tests that were skipped. Empty when all ran. */
  incomplete: string[];
}

const fileName = (path: string) => path.split(/[\\/]/).at(-1) ?? path;
const firstLine = (text: string | undefined) => (text ?? '').trim().split('\n')[0]?.slice(0, 200) ?? '';

export function readRun(report: VitestJson): SuiteRun {
  const run: SuiteRun = { ran: 0, failed: [], incomplete: [] };
  for (const file of report.testResults) {
    const failed = file.assertionResults.filter((a) => a.status === 'failed');
    const passed = file.assertionResults.filter((a) => a.status === 'passed');
    const notRun = file.assertionResults.length - failed.length - passed.length;
    run.ran += failed.length + passed.length;
    run.failed.push(...failed.map((a) => a.fullName));
    if (notRun > 0 || (file.status !== 'passed' && failed.length === 0)) {
      const reason = firstLine(file.message);
      run.incomplete.push(`${fileName(file.name)}: ${notRun} not run${reason ? ` (${reason})` : ''}`);
    }
  }
  if (run.ran === 0) run.incomplete.push('no test ran');
  // Vitest also reports errors outside every file (an unhandled rejection) only here.
  if (!report.success && run.failed.length === 0 && run.incomplete.length === 0)
    run.incomplete.push('vitest reports a failure outside the tests');
  return run;
}

/** Why the suite is not green; empty when every test ran and passed. `expected`: the tests of the first run. */
export function notGreen(run: SuiteRun, expected = 0): string[] {
  return [
    ...run.failed.map((name) => `failed: ${name}`),
    ...run.incomplete,
    ...(run.ran < expected ? [`${run.ran} tests ran, ${expected} expected`] : []),
  ];
}

export type Verdict = 'KILLED' | 'SURVIVED' | 'NOT TESTED';

/**
 * KILLED: every named test ran and failed. SURVIVED: the whole suite ran and a named test did not fail. NOT TESTED: a
 * named test did not fail, but part of the suite never ran, so nothing is known.
 */
export function judge(
  mustFail: readonly string[],
  run: SuiteRun,
  expected: number,
): { verdict: Verdict; missed: string[] } {
  const missed = mustFail.filter((needle) => !run.failed.some((name) => name.includes(needle)));
  if (missed.length === 0) return { verdict: 'KILLED', missed };
  const complete = run.incomplete.length === 0 && run.ran >= expected;
  return { verdict: complete ? 'SURVIVED' : 'NOT TESTED', missed };
}
