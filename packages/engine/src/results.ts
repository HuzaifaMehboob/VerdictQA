import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { parseCriterionTag } from './tags';

/** One acceptance criterion's outcome in a run. */
export interface CriterionResult {
  /** From the "[KEY#ID]" title tag; missing for tests without one. */
  ticketKey?: string;
  criterionId?: string;
  /** Test title without the tag. */
  title: string;
  status: 'pass' | 'fail' | 'skip';
  durationMs: number;
  /** First line(s) of the failure message, without colour codes. */
  error?: string;
  /** Screenshots Playwright attached, relative to `root`. */
  screenshots: string[];
  /** Trace kept for a failed test, relative to `root`. */
  trace?: string;
  /** Playwright's error-context.md of a failed test (full error, call log, element snapshot). */
  errorContext?: string;
  /** Set for failures once they have been triaged. */
  triage?: Triage;
}

export interface Triage {
  /** `unknown` when triage itself failed (e.g. the model gave no valid answer). */
  verdict: 'real_bug' | 'broken_test' | 'unknown';
  reason: string;
  /** For broken tests: whether the one repair attempt made the test pass. */
  repaired?: boolean;
}

/** The parts of Playwright's JSON reporter output that we read. */
interface PwReport {
  suites?: PwSuite[];
  errors?: PwError[];
}
interface PwSuite {
  suites?: PwSuite[];
  specs?: PwSpec[];
}
interface PwSpec {
  title: string;
  tests: PwTest[];
}
interface PwTest {
  status: 'expected' | 'unexpected' | 'flaky' | 'skipped';
  results: PwResult[];
}
interface PwResult {
  duration: number;
  errors?: PwError[];
  attachments?: { name: string; path?: string; contentType: string }[];
}
interface PwError {
  message?: string;
}

/**
 * Flattens Playwright's nested report (file → describe → spec → test → result)
 * into one entry per test, keyed by the criterion tag in its title.
 * `root` makes attachment paths relative, so they read well and stay portable.
 */
export function parsePlaywrightReport(report: unknown, root: string): CriterionResult[] {
  const results: CriterionResult[] = [];
  const visit = (suite: PwSuite) => {
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests) results.push(toResult(spec, test, root));
    }
    suite.suites?.forEach(visit);
  };
  ((report as PwReport).suites ?? []).forEach(visit);
  return results;
}

/** Errors outside any test (config problems, a web server that did not start). */
export function reportErrors(report: unknown): string[] {
  return ((report as PwReport).errors ?? [])
    .map((error) => cleanMessage(error.message))
    .filter((message): message is string => Boolean(message));
}

function toResult(spec: PwSpec, test: PwTest, root: string): CriterionResult {
  const { ref, title } = parseCriterionTag(spec.title);
  const last = test.results.at(-1);
  const attachments = last?.attachments ?? [];
  const relative = (file: string) => path.relative(root, file).split(path.sep).join('/');

  const result: CriterionResult = {
    ...ref,
    title,
    status: test.status === 'skipped' ? 'skip' : test.status === 'unexpected' ? 'fail' : 'pass',
    durationMs: Math.round(last?.duration ?? 0),
    screenshots: attachments
      .filter((a) => a.name === 'screenshot' && a.path)
      .map((a) => relative(a.path!)),
  };

  const error = cleanMessage(last?.errors?.[0]?.message);
  if (result.status === 'fail' && error) result.error = error;
  const find = (name: string) => attachments.find((a) => a.name === name && a.path)?.path;
  if (result.status === 'fail') {
    const trace = find('trace');
    const errorContext = find('error-context');
    if (trace) result.trace = relative(trace);
    if (errorContext) result.errorContext = relative(errorContext);
  }
  return result;
}

/** Keeps the readable head of a Playwright error: no colours, at most 6 lines. */
function cleanMessage(message: string | undefined): string | undefined {
  if (!message) return undefined;
  return stripVTControlCharacters(message).split('\n').slice(0, 6).join('\n').trim() || undefined;
}

/**
 * What a result means for the person reading the report:
 * pass (✓), a real bug (✗), something to look at (⚠: a broken test that
 * could not be repaired, or a failure that could not be triaged), or a vague
 * criterion with no test (⚠).
 */
export type Outcome = 'pass' | 'real_bug' | 'attention' | 'vague';

export function outcomeOf(result: CriterionResult): Outcome {
  if (result.status === 'pass') return 'pass';
  if (result.status === 'skip') return 'vague';
  return result.triage?.verdict === 'real_bug' ? 'real_bug' : 'attention';
}

export interface RunCounts {
  total: number;
  passed: number;
  realBugs: number;
  attention: number;
  vague: number;
}

export function countResults(results: CriterionResult[]): RunCounts {
  const count = (outcome: Outcome) => results.filter((r) => outcomeOf(r) === outcome).length;
  return {
    total: results.length,
    passed: count('pass'),
    realBugs: count('real_bug'),
    attention: count('attention'),
    vague: count('vague'),
  };
}
