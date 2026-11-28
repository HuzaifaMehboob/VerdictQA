import { z } from 'zod';
import type { Ask } from './claude';
import type { Ticket } from './jira';

export const criterionSchema = z.object({
  id: z.string().trim().min(1),
  text: z.string().trim().min(1),
  vague: z.boolean(),
  reason: z.string().trim(),
});

export type Criterion = z.infer<typeof criterionSchema>;

const criteriaSchema = z.array(criterionSchema);

export class ParseError extends Error {
  override name = 'ParseError';
}

export function parsePrompt(ticket: Pick<Ticket, 'key' | 'title' | 'description'>): string {
  return `Read this Jira ticket and list its acceptance criteria as JSON.

Reply with ONLY a JSON array: no prose, no code fences. Each element looks like:
{"id": "AC1", "text": "...", "vague": false, "reason": "..."}

Rules:
- One element per acceptance criterion, in the order they appear. If the ticket has an "Acceptance criteria" section, use only that section; otherwise infer the criteria from the description.
- id: "AC1", "AC2", ... in order.
- text: the criterion as written. You may tidy whitespace, but do not change its meaning or add detail.
- vague: true when the criterion has no observable result a test could check in the app, for example "should be fast", "should feel intuitive", "works well on all devices". false when a test can check a concrete outcome (text shown, element visible or hidden, a value saved).
- reason: one short sentence. For a vague criterion, say what observable result is missing. For a clear one, name the result a test would check.

Ticket: ${ticket.key}
Title: ${ticket.title}
Description:
<<<
${ticket.description || '(empty)'}
>>>`;
}

/** Pulls the JSON array out of an answer, tolerating code fences or stray prose. */
export function extractJsonArray(answer: string): unknown {
  const unfenced = answer.replace(/```(?:json)?/gi, '');
  const start = unfenced.indexOf('[');
  const end = unfenced.lastIndexOf(']');
  if (start === -1 || end <= start) {
    throw new ParseError('the answer contains no JSON array');
  }
  try {
    return JSON.parse(unfenced.slice(start, end + 1));
  } catch (error) {
    throw new ParseError(`the JSON does not parse: ${(error as Error).message}`);
  }
}

export function validateCriteria(answer: string): Criterion[] {
  const result = criteriaSchema.safeParse(extractJsonArray(answer));
  if (!result.success) {
    const problems = result.error.issues
      .slice(0, 5)
      .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('; ');
    throw new ParseError(`the JSON does not match the schema: ${problems}`);
  }
  // Ids are ours to keep stable: renumber in order regardless of what the model chose.
  return result.data.map((criterion, index) => ({ ...criterion, id: `AC${index + 1}` }));
}

export interface ParseCriteriaOptions {
  ask: Ask;
  model: string;
}

/** Turns a ticket into structured criteria with a cheap model. Retries once on an invalid answer. */
export async function parseCriteria(
  ticket: Pick<Ticket, 'key' | 'title' | 'description'>,
  { ask, model }: ParseCriteriaOptions,
): Promise<Criterion[]> {
  const prompt = parsePrompt(ticket);
  const first = await ask({ model, prompt, label: `parse ${ticket.key}` });
  try {
    return validateCriteria(first);
  } catch (error) {
    if (!(error instanceof ParseError)) throw error;

    const retryPrompt = `${prompt}

Your previous answer was not valid: ${error.message}.
Previous answer:
<<<
${first}
>>>
Reply again with only the corrected JSON array.`;
    const second = await ask({ model, prompt: retryPrompt, label: `parse ${ticket.key} (retry)` });
    try {
      return validateCriteria(second);
    } catch (retryError) {
      throw new ParseError(
        `Could not parse the criteria of ${ticket.key} after one retry: ${(retryError as Error).message}`,
      );
    }
  }
}
