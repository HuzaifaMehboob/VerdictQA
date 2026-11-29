import { z } from 'zod';
import { askValidated, extractJson, schemaProblems } from './answer';
import type { Ask } from './claude';
import { PlanError, prepareTestCode } from './plan';
import type { CriterionRef } from './tags';

/**
 * Decides whether a failed test found a real bug or is itself broken, and
 * for a broken test proposes a fixed version (QA-8).
 */

export class TriageError extends Error {
  override name = 'TriageError';
}

const triageSchema = z.object({
  verdict: z.enum(['real_bug', 'broken_test']),
  reason: z.string().trim().min(1),
  fixedTest: z.string().optional(),
});

export interface TriageAnswer {
  verdict: 'real_bug' | 'broken_test';
  reason: string;
  /** For broken tests: the corrected, tagged test(...) call, ready to put in the spec. */
  fixedTest?: string;
}

export interface TriageInput {
  ticket: { key: string; title: string };
  criterion: { id: string; text: string };
  baseUrl: string;
  /** The failing test's source. */
  testCode: string;
  /** Playwright's error, call log and element snapshot. */
  errorDetails: string;
  /** Screenshot taken when the test failed, sent as an image. */
  screenshot?: string;
}

export const TRIAGE_SYSTEM_PROMPT =
  'You review failed Playwright end-to-end tests and reply with a single JSON object.';

export function triagePrompt(input: TriageInput): string {
  const { ticket, criterion } = input;
  return `A Playwright end-to-end test failed. Decide whether the app has a real bug or the test itself is broken.

App under test: ${input.baseUrl}
Ticket: ${ticket.key} — ${ticket.title}
Criterion ${criterion.id}: ${criterion.text}

The test:
<<<
${input.testCode}
>>>

The failure (Playwright's error, call log and element snapshot):
<<<
${input.errorDetails || '(no details)'}
>>>
${input.screenshot ? '\nThe attached image is the screenshot taken when the test failed.\n' : ''}
Verdicts:
- real_bug: the app does not do what the criterion says. Judge by the criterion, not by the test: if what the app shows contradicts the criterion, it is a real bug even if the test could be written better.
- broken_test: the app does what the criterion says, but the test fails anyway, for example a wrong locator, a wrong assumption about the page, or an assertion that does not match the criterion.

Reply with ONLY a JSON object, no code fences:
{"verdict": "real_bug" or "broken_test", "reason": "one or two sentences on what you saw", "fixedTest": "for broken_test only: the complete corrected test(...) call"}

Rules for fixedTest: keep the title and the final screenshot line; use page.getByRole, getByText, getByLabel or getByPlaceholder (no getByTestId, CSS or XPath); web-first assertions; no page.waitForTimeout; declare only variables you use. Never weaken the test to make it pass: it must still check the criterion.`;
}

async function validateTriage(answer: string, ref: CriterionRef): Promise<TriageAnswer> {
  const result = triageSchema.safeParse(extractJson(answer, '{', TriageError));
  if (!result.success) {
    throw new TriageError(`the JSON does not match the schema: ${schemaProblems(result.error)}`);
  }
  const { verdict, reason, fixedTest } = result.data;
  if (verdict === 'real_bug' || !fixedTest?.trim()) return { verdict, reason };
  try {
    return { verdict, reason, fixedTest: await prepareTestCode(fixedTest, ref) };
  } catch (error) {
    if (error instanceof PlanError)
      throw new TriageError(`fixedTest is not usable: ${error.message}`);
    throw error;
  }
}

/** Asks the repair model for a verdict. Retries once on an invalid answer. */
export function triageFailure(
  input: TriageInput,
  { ask, model }: { ask: Ask; model: string },
): Promise<TriageAnswer> {
  const ref = { ticketKey: input.ticket.key, criterionId: input.criterion.id };
  return askValidated({
    ask,
    request: {
      model,
      prompt: triagePrompt(input),
      system: TRIAGE_SYSTEM_PROMPT,
      images: input.screenshot ? [input.screenshot] : undefined,
      step: 'repair',
      label: `repair ${input.ticket.key} ${input.criterion.id}`,
    },
    validate: (answer) => validateTriage(answer, ref),
    Invalid: TriageError,
    expected: 'the corrected JSON object',
    giveUp: `Could not triage ${input.ticket.key} ${input.criterion.id}`,
  });
}
