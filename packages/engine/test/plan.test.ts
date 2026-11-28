import { describe, expect, it, vi } from 'vitest';
import type { Ask } from '../src/claude';
import {
  cleanHtml,
  extractCode,
  fetchPageSnapshot,
  planPrompt,
  PlanError,
  writeTest,
} from '../src/plan';

const input = {
  ticket: { key: 'PD-1', title: 'Add item' },
  criterion: {
    id: 'AC1',
    text: 'Given I add "Milk", it appears at the top',
    vague: false,
    reason: '',
  },
  baseUrl: 'http://localhost:5173',
};

const goodTest = `test('AC1: new item at top', async ({ page }, testInfo) => {
  await page.goto('/');
  await expect(page.getByRole('listitem').first()).toHaveText('Milk');
  await page.screenshot({ path: testInfo.outputPath('AC1.png'), fullPage: true });
});`;

/** writeTest replaces the model's title ("AC1: ...") with the tagged one. */
const taggedTest = goodTest.replace("'AC1: new item at top'", '"[PD-1#AC1] new item at top"');

describe('planPrompt', () => {
  it('states the criterion, the URL and the rules', () => {
    const prompt = planPrompt(input);
    expect(prompt).toContain('App under test: http://localhost:5173');
    expect(prompt).toContain('Ticket: PD-1 — Add item');
    expect(prompt).toContain('Criterion AC1: Given I add "Milk", it appears at the top');
    expect(prompt).toContain('page.getByRole, page.getByText');
    expect(prompt).toContain('Do not use getByTestId');
    expect(prompt).toContain("testInfo.outputPath('AC1.png')");
    expect(prompt).toMatch(/Never change or delete production data/);
  });
});

describe('page context', () => {
  it('adds the whole ticket and the page HTML when given', () => {
    const prompt = planPrompt({
      ...input,
      ticket: { ...input.ticket, description: '- Given a duplicate, an error shows' },
      pageHtml: '<button disabled>Add</button>',
    });
    expect(prompt).toContain('The whole ticket, for context');
    expect(prompt).toContain('- Given a duplicate, an error shows');
    expect(prompt).toContain('<button disabled>Add</button>');
    expect(prompt).toMatch(/never toHaveCount\(0\)/);
  });

  it('leaves both out when they are missing', () => {
    expect(planPrompt(input)).not.toContain('<<<');
  });

  it('strips head, scripts, styles and comments from the page', () => {
    const html = `<!doctype html><html><head><title>x</title><link rel="stylesheet" href="a.css"></head>
<body>
  <!-- note -->
  <main><h1>Items</h1>   <button   disabled>Add</button></main>

  <script type="module" src="app.js"></script><style>p{}</style>
</body></html>`;
    expect(cleanHtml(html)).toBe('<main><h1>Items</h1> <button disabled>Add</button></main>');
  });

  it('fetches a snapshot, or returns undefined when the app is down', async () => {
    const ok = vi.fn<typeof fetch>(async () => new Response('<body><p>Hi</p></body>'));
    expect(await fetchPageSnapshot('http://app', { fetch: ok, headers: { 'x-a': '1' } })).toBe(
      '<p>Hi</p>',
    );
    expect(ok.mock.calls[0]![1]?.headers).toEqual({ 'x-a': '1' });
    const down = vi.fn<typeof fetch>(async () => {
      throw new TypeError('fetch failed');
    });
    expect(await fetchPageSnapshot('http://app', { fetch: down })).toBeUndefined();
  });
});

describe('extractCode', () => {
  it('takes the fenced block and drops explanations and Playwright imports', () => {
    const answer = `Here is the test:\n\n\`\`\`typescript\nimport { test, expect } from '@playwright/test';\n\n${goodTest}\n\`\`\`\n\nThis checks the order.`;
    expect(extractCode(answer)).toBe(goodTest);
  });

  it('accepts bare code', () => {
    expect(extractCode(`\n${goodTest}\n`)).toBe(goodTest);
  });

  it('rejects answers without a test() call', () => {
    expect(() => extractCode('I cannot write this test.')).toThrow(PlanError);
  });
});

describe('writeTest', () => {
  it('returns clean code from the plan model with the plan system prompt', async () => {
    const ask = vi.fn<Ask>(async () => '```ts\n' + goodTest + '\n```');
    expect(await writeTest(input, { ask, model: 'claude-opus-5-5' })).toBe(taggedTest);
    expect(ask.mock.calls[0]![0]).toMatchObject({
      model: 'claude-opus-5-5',
      label: 'plan PD-1 AC1',
      system: expect.stringContaining('Playwright'),
    });
  });

  it('retries once when the code does not parse', async () => {
    const ask = vi
      .fn<Ask>()
      .mockResolvedValueOnce("test('AC1: x', async ({ page }) => { await page.goto('/'); ")
      .mockResolvedValueOnce(goodTest);
    expect(await writeTest(input, { ask, model: 'm' })).toBe(taggedTest);
    expect(ask.mock.calls[1]![0].prompt).toMatch(/not usable: the code does not parse/);
  });

  it('retries when the title is not a plain string', async () => {
    const ask = vi
      .fn<Ask>()
      .mockResolvedValueOnce(goodTest.replace("'AC1: new item at top'", '`AC1: ${name}`'))
      .mockResolvedValueOnce(goodTest);
    expect(await writeTest(input, { ask, model: 'm' })).toBe(taggedTest);
    expect(ask.mock.calls[1]![0].prompt).toMatch(/title is not a plain quoted string/);
  });

  it('gives up after one retry', async () => {
    const ask = vi.fn<Ask>(async () => 'no code, sorry');
    await expect(writeTest(input, { ask, model: 'm' })).rejects.toThrow(
      /Could not write a test for PD-1 AC1 after one retry/,
    );
  });
});
