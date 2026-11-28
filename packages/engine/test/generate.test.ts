import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Ask } from '../src/claude';
import { generateSpecs } from '../src/generate';
import { parseTicketsMarkdown, ticketsFileSource } from '../src/tickets-file';

const markdown = `# Demo tickets

Intro text.

---

## PD-1 · Add item

As a visitor, I want to add items.

### Acceptance criteria

- Given I add "Milk", it appears at the top
- It should feel fast

## PD-2: Delete item

### Acceptance criteria

- Given I confirm, the item is removed
`;

const testFor = (id: string) => `test('${id}: generated', async ({ page }, testInfo) => {
  await page.goto('/');
  await expect(page.getByText('Milk')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('${id}.png'), fullPage: true });
});`;

/** A fake model: answers parse prompts with criteria and plan prompts with a test. */
const fakeAsk: Ask = async ({ prompt, label }) => {
  if (label?.startsWith('parse')) {
    const isPd1 = prompt.includes('Ticket: PD-1');
    return JSON.stringify(
      isPd1
        ? [
            {
              id: 'AC1',
              text: 'Given I add "Milk", it appears at the top',
              vague: false,
              reason: 'Shown first.',
            },
            {
              id: 'AC2',
              text: 'It should feel fast',
              vague: true,
              reason: 'No observable result.',
            },
          ]
        : [
            {
              id: 'AC1',
              text: 'Given I confirm, the item is removed',
              vague: false,
              reason: 'Gone.',
            },
          ],
    );
  }
  const id = /Criterion (AC\d+):/.exec(prompt)![1]!;
  return '```ts\n' + testFor(id) + '\n```';
};

describe('parseTicketsMarkdown', () => {
  it('reads each "## KEY · Title" section as a ticket', () => {
    const tickets = parseTicketsMarkdown(markdown, 'jira-tickets.md');
    expect(tickets.map((t) => [t.key, t.title])).toEqual([
      ['PD-1', 'Add item'],
      ['PD-2', 'Delete item'],
    ]);
    expect(tickets[0]!.acceptanceCriteria).toEqual([
      'Given I add "Milk", it appears at the top',
      'It should feel fast',
    ]);
    expect(tickets[0]!.url).toBe('jira-tickets.md#pd-1');
  });
});

describe('generateSpecs', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'qa-generate-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('writes one formatted spec file per ticket, with fixme for vague criteria', async () => {
    const tickets = parseTicketsMarkdown(markdown);
    const ask = vi.fn(fakeAsk);
    const results = await generateSpecs(['PD-1', 'PD-2'], {
      getTicket: async (key) => tickets.find((t) => t.key === key)!,
      ask,
      models: { parse: 'haiku', plan: 'opus' },
      baseUrl: 'http://localhost:5173',
      outDir: dir,
      fetch: async () => {
        throw new Error('offline');
      },
    });

    expect(results.map((r) => [r.key, r.tests, r.vague])).toEqual([
      ['PD-1', 1, 1],
      ['PD-2', 1, 0],
    ]);
    // 2 parse calls + 2 plan calls (the vague criterion is skipped).
    expect(ask).toHaveBeenCalledTimes(4);
    expect(ask.mock.calls.filter(([r]) => r.model === 'opus')).toHaveLength(2);

    const spec = readFileSync(path.join(dir, 'PD-1.spec.ts'), 'utf8');
    expect(spec).toContain("import { test, expect } from '@playwright/test';");
    expect(spec).toContain("test.describe('PD-1: Add item', () => {");
    expect(spec).toContain("  test('[PD-1#AC1] generated', async ({ page }, testInfo) => {");
    expect(spec).toContain('// AC2 is vague, so no test was written: No observable result.');
    expect(spec).toContain("test.fixme('[PD-1#AC2] It should feel fast', async () => {});");
    expect(spec).not.toContain('```');
  });

  it('looks tickets up in the file and explains a missing key', async () => {
    const file = path.join(dir, 'tickets.md');
    await import('node:fs/promises').then((fs) => fs.writeFile(file, markdown));
    const lookup = ticketsFileSource(file);
    expect((await lookup('pd-2')).title).toBe('Delete item');
    await expect(lookup('PD-9')).rejects.toThrow(/PD-9 is not in .* It has: PD-1, PD-2/);
  });
});
