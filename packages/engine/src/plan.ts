import { format } from 'prettier';
import type { Ask } from './claude';
import type { Ticket } from './jira';
import type { Criterion } from './parse';
import { tagTestTitle } from './tags';

export const PLAN_SYSTEM_PROMPT =
  'You write Playwright end-to-end tests in TypeScript. Reply with code only.';

export class PlanError extends Error {
  override name = 'PlanError';
}

export interface PlanInput {
  ticket: Pick<Ticket, 'key' | 'title'> & { description?: string };
  criterion: Criterion;
  /** The app under test. Playwright's `baseURL` points here. */
  baseUrl: string;
  /** Cleaned HTML of the page at load time (see {@link fetchPageSnapshot}), if it could be fetched. */
  pageHtml?: string;
}

export function planPrompt({ ticket, criterion, baseUrl, pageHtml }: PlanInput): string {
  const { id } = criterion;
  const context = [
    ticket.description
      ? `The whole ticket, for context (other criteria often explain how to reach a state):\n<<<\n${ticket.description}\n>>>`
      : '',
    pageHtml
      ? `HTML of the page when it first loads (scripts removed; elements marked hidden are in the DOM but not shown; items and dialogs are created by JavaScript):\n<<<\n${pageHtml}\n>>>`
      : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  return `Write one Playwright test for this acceptance criterion.

App under test: ${baseUrl} (Playwright's baseURL is set to it, so navigate with page.goto('/')).
Ticket: ${ticket.key} — ${ticket.title}
Criterion ${id}: ${criterion.text}
${context ? `\n${context}\n` : ''}
Rules:
- Output exactly one test(...) call and nothing else: no imports, no test.describe, no comments outside the test, no explanation, no code fences. \`test\` and \`expect\` from '@playwright/test' are already imported.
- Give it a plain quoted string title that summarises the criterion (not a template literal), with the signature: test('<short summary>', async ({ page }, testInfo) => { ... })
- Start with: await page.goto('/');
- Find elements with page.getByRole, page.getByText, page.getByLabel or page.getByPlaceholder. Do not use getByTestId, CSS or XPath selectors, even when the HTML has data-testid attributes. Base names and roles on the HTML above when it is given; do not guess with broad regexes.
- Scope locators to the region you mean (for example page.getByRole('list').getByText(name)), because the same text can also appear in dialogs or hidden elements elsewhere on the page.
- Hidden elements stay in the DOM, so toHaveCount and getByText still find them. To check that something disappeared or is hidden, use expect(locator).toBeHidden() or .not.toBeVisible(), never toHaveCount(0).
- A list item can contain more than its name (for example a Delete button), so check its name with toContainText or a scoped getByText, not an exact toHaveText on the whole item.
- getByText, toHaveText and toContainText normalise whitespace, so they cannot tell "a  b" from "a b". When spacing matters, read the exact text: expect(await locator.textContent()).toBe('a b').
- Reach states the way a user would, as the ticket describes. A disabled button cannot be clicked: clicking it waits until the test times out.
- Check the observable result with web-first assertions such as toBeVisible(), toBeHidden(), toContainText(), toHaveValue(), toBeDisabled(). Never use page.waitForTimeout.
- The test runs in a fresh browser with no data, in any order with other tests: create any data it needs through the UI inside this test.
- End with: await page.screenshot({ path: testInfo.outputPath('${id}.png'), fullPage: true });
- The code is linted: declare only variables you use.
- Never change or delete production data, and only visit the app under test.`;
}

/**
 * Fetches the app's start page and strips it down for the prompt: no scripts,
 * styles, comments or head, collapsed whitespace, capped length. Returns
 * undefined (and the prompt goes without it) if the app is not reachable.
 */
export async function fetchPageSnapshot(
  baseUrl: string,
  {
    fetch: fetchFn = fetch,
    headers = {},
    maxLength = 12_000,
  }: { fetch?: typeof fetch; headers?: Record<string, string>; maxLength?: number } = {},
): Promise<string | undefined> {
  try {
    const response = await fetchFn(baseUrl, { headers, signal: AbortSignal.timeout(10_000) });
    if (!response.ok) return undefined;
    return cleanHtml(await response.text()).slice(0, maxLength) || undefined;
  } catch {
    return undefined;
  }
}

export function cleanHtml(html: string): string {
  return html
    .replace(/<head[\s\S]*?<\/head>/gi, '')
    .replace(/<(script|style|svg|noscript)[\s\S]*?<\/\1>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\/?(?:html|body)[^>]*>|<!doctype[^>]*>/gi, '')
    .replace(/\n\s*\n+/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

const FENCE = /```[a-zA-Z]*\s*\n([\s\S]*?)```/;
const PLAYWRIGHT_IMPORT = /^\s*import\s[^;]*from\s+['"]@playwright\/test['"];?\s*$/gm;

/** Keeps only the code: the first fenced block if there is one, minus any Playwright import. */
export function extractCode(answer: string): string {
  const fenced = FENCE.exec(answer);
  const code = (fenced?.[1] ?? answer).replace(PLAYWRIGHT_IMPORT, '').trim();
  if (!/^test(?:\.\w+)?\(/m.test(code)) {
    throw new PlanError('the answer contains no test(...) call');
  }
  return code;
}

/** Throws if the code is not valid TypeScript (Prettier's parser doubles as a syntax check). */
export async function checkSyntax(code: string): Promise<void> {
  try {
    await format(`import { test, expect } from '@playwright/test';\n${code}`, {
      parser: 'typescript',
    });
  } catch (error) {
    throw new PlanError(`the code does not parse: ${(error as Error).message.split('\n')[0]}`);
  }
}

export interface WriteTestOptions {
  ask: Ask;
  model: string;
}

/** Asks the plan model for one test() for one criterion. Retries once if the code is unusable. */
export async function writeTest(
  input: PlanInput,
  { ask, model }: WriteTestOptions,
): Promise<string> {
  const prompt = planPrompt(input);
  const label = `plan ${input.ticket.key} ${input.criterion.id}`;

  const ref = { ticketKey: input.ticket.key, criterionId: input.criterion.id };
  const attempt = async (text: string): Promise<string> => {
    const code = tagTestTitle(extractCode(text), ref);
    if (!code) throw new PlanError('the test title is not a plain quoted string');
    await checkSyntax(code);
    return code;
  };

  const first = await ask({ model, prompt, system: PLAN_SYSTEM_PROMPT, label });
  try {
    return await attempt(first);
  } catch (error) {
    if (!(error instanceof PlanError)) throw error;
    const second = await ask({
      model,
      system: PLAN_SYSTEM_PROMPT,
      label: `${label} (retry)`,
      prompt: `${prompt}

Your previous answer was not usable: ${error.message}.
Previous answer:
<<<
${first}
>>>
Reply again with only the corrected test(...) call.`,
    });
    try {
      return await attempt(second);
    } catch (retryError) {
      throw new PlanError(
        `Could not write a test for ${input.ticket.key} ${input.criterion.id} after one retry: ${(retryError as Error).message}`,
      );
    }
  }
}
