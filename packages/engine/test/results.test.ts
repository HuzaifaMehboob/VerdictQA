import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { countResults, outcomeOf, parsePlaywrightReport, reportErrors } from '../src/results';

const root = path.resolve('/repo');
const artifact = (...parts: string[]) => path.join(root, 'runs', 'r1', 'artifacts', ...parts);

/** Shaped like Playwright's JSON reporter output: file → describe → spec → test → result. */
const report = {
  config: {},
  stats: { expected: 1, unexpected: 1, skipped: 1, flaky: 0 },
  errors: [{ message: '\u001b[31mError: Timed out waiting for the web server\u001b[39m' }],
  suites: [
    {
      title: 'PD-2.spec.ts',
      specs: [],
      suites: [
        {
          title: 'PD-2: Delete item with confirmation',
          specs: [
            {
              title: '[PD-2#AC1] Delete opens a dialog',
              tests: [
                {
                  status: 'expected',
                  results: [
                    {
                      status: 'passed',
                      duration: 812.4,
                      attachments: [
                        {
                          name: 'screenshot',
                          contentType: 'image/png',
                          path: artifact('pd2-ac1', 'test-finished-1.png'),
                        },
                      ],
                    },
                  ],
                },
              ],
            },
            {
              title: '[PD-2#AC4] Confirming Delete removes the item',
              tests: [
                {
                  status: 'unexpected',
                  results: [
                    {
                      status: 'failed',
                      duration: 6001,
                      errors: [
                        {
                          message:
                            "\u001b[2mexpect(\u001b[22mlocator\u001b[2m).\u001b[22mtoBeHidden\u001b[2m()\u001b[22m failed\n\nLocator: getByRole('list').getByText('Milk')\nExpected: hidden\nReceived: visible\nTimeout: 5000ms\n\nCall log:\n  - waiting",
                        },
                      ],
                      attachments: [
                        {
                          name: 'screenshot',
                          contentType: 'image/png',
                          path: artifact('pd2-ac4', 'test-failed-1.png'),
                        },
                        {
                          name: 'trace',
                          contentType: 'application/zip',
                          path: artifact('pd2-ac4', 'trace.zip'),
                        },
                        {
                          name: 'error-context',
                          contentType: 'text/markdown',
                          path: artifact('pd2-ac4', 'error-context.md'),
                        },
                      ],
                    },
                  ],
                },
              ],
            },
            {
              title: '[PD-2#AC5] Vague criterion',
              tests: [{ status: 'skipped', results: [{ status: 'skipped', duration: 0 }] }],
            },
          ],
        },
      ],
    },
    {
      title: 'smoke.spec.ts',
      specs: [
        {
          title: 'untagged test',
          tests: [{ status: 'expected', results: [{ status: 'passed', duration: 10 }] }],
        },
      ],
    },
  ],
};

describe('parsePlaywrightReport', () => {
  const results = parsePlaywrightReport(report, root);

  it('flattens nested suites into one result per test, mapped by the title tag', () => {
    expect(results.map((r) => [r.ticketKey, r.criterionId, r.status])).toEqual([
      ['PD-2', 'AC1', 'pass'],
      ['PD-2', 'AC4', 'fail'],
      ['PD-2', 'AC5', 'skip'],
      [undefined, undefined, 'pass'],
    ]);
    expect(results[0]).toEqual({
      ticketKey: 'PD-2',
      criterionId: 'AC1',
      title: 'Delete opens a dialog',
      status: 'pass',
      durationMs: 812,
      screenshots: ['runs/r1/artifacts/pd2-ac1/test-finished-1.png'],
    });
  });

  it('keeps a failure readable: no colour codes, the first lines only, screenshot and trace', () => {
    const failed = results[1]!;
    expect(failed.error).toBe(
      "expect(locator).toBeHidden() failed\n\nLocator: getByRole('list').getByText('Milk')\nExpected: hidden\nReceived: visible\nTimeout: 5000ms",
    );
    expect(failed.screenshots).toEqual(['runs/r1/artifacts/pd2-ac4/test-failed-1.png']);
    expect(failed.trace).toBe('runs/r1/artifacts/pd2-ac4/trace.zip');
    expect(failed.errorContext).toBe('runs/r1/artifacts/pd2-ac4/error-context.md');
  });

  it('keeps the title of untagged tests', () => {
    expect(results[3]).toMatchObject({ title: 'untagged test', screenshots: [] });
  });

  it('copes with an empty report', () => {
    expect(parsePlaywrightReport({}, root)).toEqual([]);
  });
});

describe('reportErrors and countResults', () => {
  it('reads errors outside tests without colour codes', () => {
    expect(reportErrors(report)).toEqual(['Error: Timed out waiting for the web server']);
  });

  it('counts outcomes: an untriaged failure needs attention, a skipped test is vague', () => {
    expect(countResults(parsePlaywrightReport(report, root))).toEqual({
      total: 4,
      passed: 2,
      realBugs: 0,
      attention: 1,
      vague: 1,
    });
  });
});

describe('outcomeOf', () => {
  const failed = { title: 't', status: 'fail' as const, durationMs: 1, screenshots: [] };

  it('maps triage verdicts to outcomes', () => {
    expect(outcomeOf({ ...failed, triage: { verdict: 'real_bug', reason: 'r' } })).toBe('real_bug');
    expect(
      outcomeOf({ ...failed, triage: { verdict: 'broken_test', reason: 'r', repaired: false } }),
    ).toBe('attention');
    expect(outcomeOf({ ...failed, triage: { verdict: 'unknown', reason: 'r' } })).toBe('attention');
    expect(outcomeOf({ ...failed, status: 'pass' })).toBe('pass');
    expect(outcomeOf({ ...failed, status: 'skip' })).toBe('vague');
  });
});
