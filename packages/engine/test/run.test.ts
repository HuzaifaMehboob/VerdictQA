import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Ask } from '../src/claude';
import { formatRun } from '../src/format';
import type { Ticket } from '../src/jira';
import { isSpecFresh, metaPathFor, readSpecMeta, ticketHash } from '../src/meta';
import { runTickets, type RunTicketsOptions } from '../src/run';
import type { RunPlaywrightOptions } from '../src/runner';

const ticket = (criteria: string[]): Ticket => ({
  key: 'PD-1',
  title: 'Add item',
  url: 'tickets.md#pd-1',
  description: criteria.map((c) => `- ${c}`).join('\n'),
  acceptanceCriteria: criteria,
});

/** Answers parse prompts with one criterion per line and plan prompts with a passing test. */
const fakeAsk = vi.fn<Ask>(async ({ prompt, label }) => {
  if (label?.startsWith('parse')) {
    const lines = /<<<\n([\s\S]*?)\n>>>/.exec(prompt)![1]!.split('\n');
    return JSON.stringify(
      lines.map((line, i) => ({ id: `AC${i + 1}`, text: line.slice(2), vague: false, reason: '' })),
    );
  }
  return `test('summary', async ({ page }) => {\n  await page.goto('/');\n  await expect(page).toHaveTitle(/QA/);\n});`;
});

/** Stands in for Playwright: writes a report with one passing and one failing criterion. */
const fakePlaywright = vi.fn(async ({ runDir, root }: RunPlaywrightOptions) => {
  const report = {
    suites: [
      {
        specs: [
          {
            title: '[PD-1#AC1] summary',
            tests: [{ status: 'expected', results: [{ duration: 1200 }] }],
          },
          {
            title: '[PD-1#AC2] summary',
            tests: [
              {
                status: 'unexpected',
                results: [
                  {
                    duration: 5000,
                    errors: [{ message: 'expect(locator).toBeHidden() failed' }],
                    attachments: [
                      {
                        name: 'screenshot',
                        contentType: 'image/png',
                        path: path.join(root, 'runs', 'x', 'shot.png'),
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  };
  writeFileSync(runDir.report, JSON.stringify(report));
  return report;
});

describe('ticketHash', () => {
  it('changes when the criteria change, not when only whitespace does', () => {
    const a = ticketHash(ticket(['Given A, then B']));
    expect(ticketHash(ticket(['Given  A,\nthen B ']))).toBe(a);
    expect(ticketHash(ticket(['Given A, then C']))).not.toBe(a);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });

  it('falls back to the description when no criteria were found', () => {
    const plain = (description: string) => ({ description, acceptanceCriteria: [] });
    expect(ticketHash(plain('one'))).not.toBe(ticketHash(plain('two')));
  });
});

describe('runTickets', () => {
  let root: string;
  let options: RunTicketsOptions;
  let current: Ticket;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'qa-run-'));
    current = ticket(['Given A, then B', 'Given C, then D']);
    fakeAsk.mockClear();
    fakePlaywright.mockClear();
    options = {
      getTicket: async () => current,
      ask: fakeAsk,
      models: { parse: 'haiku', plan: 'opus' },
      baseUrl: 'http://localhost:5173',
      testsDir: path.join(root, 'tests', 'qa'),
      runsDir: path.join(root, 'runs'),
      root,
      pageHtml: '<main></main>',
      runPlaywright: fakePlaywright,
    };
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('generates on the first run, then reuses the spec with no AI call', async () => {
    const first = await runTickets(['PD-1'], options);
    expect(first.specs).toEqual([
      { key: 'PD-1', file: path.join(root, 'tests', 'qa', 'PD-1.spec.ts'), reused: false },
    ]);
    expect(fakeAsk).toHaveBeenCalledTimes(3); // 1 parse + 2 plan

    const spec = first.specs[0]!.file;
    const meta = await readSpecMeta(spec);
    expect(meta).toMatchObject({
      ticket: 'PD-1',
      hash: ticketHash(current),
      models: { parse: 'haiku', plan: 'opus' },
    });
    expect(metaPathFor(spec)).toBe(path.join(root, 'tests', 'qa', 'PD-1.meta.json'));
    expect(await isSpecFresh(spec, current)).toBe(true);

    fakeAsk.mockClear();
    const second = await runTickets(['PD-1'], options);
    expect(second.specs[0]!.reused).toBe(true);
    expect(fakeAsk).not.toHaveBeenCalled();
    expect(fakePlaywright).toHaveBeenCalledTimes(2);
  });

  it('regenerates when the criteria change or --regenerate is set', async () => {
    await runTickets(['PD-1'], options);

    current = ticket(['Given A, then B', 'Given C, then E']);
    fakeAsk.mockClear();
    expect((await runTickets(['PD-1'], options)).specs[0]!.reused).toBe(false);
    expect(fakeAsk).toHaveBeenCalledTimes(3);

    fakeAsk.mockClear();
    expect((await runTickets(['PD-1'], { ...options, regenerate: true })).specs[0]!.reused).toBe(
      false,
    );
    expect(fakeAsk).toHaveBeenCalledTimes(3);
  });

  it('saves results.json in the run folder and summarises ✓ / ✗ per criterion', async () => {
    const { run, specs } = await runTickets(['PD-1'], options);

    expect(run.counts).toEqual({ total: 2, passed: 1, failed: 1, skipped: 0 });
    expect(run.files).toEqual(['tests/qa/PD-1.spec.ts']);
    expect(run.resultsFile).toBe(`runs/${run.runId}/results.json`);
    const saved = JSON.parse(readFileSync(path.join(root, run.resultsFile), 'utf8'));
    expect(saved.results).toHaveLength(2);
    expect(existsSync(path.join(root, 'runs', run.runId, 'playwright.json'))).toBe(true);

    const [call] = fakePlaywright.mock.calls[0]!;
    expect(call.baseUrl).toBe('http://localhost:5173');
    expect(call.runDir.artifacts).toBe(path.join(root, 'runs', run.runId, 'artifacts'));

    const summary = formatRun(run, specs);
    expect(summary).toContain('Specs: 0 reused, 1 generated');
    expect(summary).toContain('  ✓ AC1  summary (1.2s)');
    expect(summary).toContain('  ✗ AC2  summary (5.0s)');
    expect(summary).toContain('         expect(locator).toBeHidden() failed');
    expect(summary).toContain('         screenshot: runs/x/shot.png');
    expect(summary).toContain('2 criteria · 1 passed · 1 failed · 0 skipped');
  });
});
