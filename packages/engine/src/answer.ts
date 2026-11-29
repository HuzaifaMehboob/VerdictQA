import type { z } from 'zod';
import type { Ask, AskClaudeRequest } from './claude';

/**
 * Helpers for turning a model's free-text answer into something usable:
 * pull JSON out of it, and give the model exactly one chance to fix an
 * answer that does not validate.
 */

type ErrorClass = new (message: string) => Error;

/** Pulls the JSON array (`[`) or object (`{`) out of an answer, tolerating code fences or stray prose. */
export function extractJson(answer: string, open: '[' | '{', Invalid: ErrorClass): unknown {
  const close = open === '[' ? ']' : '}';
  const unfenced = answer.replace(/```(?:json)?/gi, '');
  const start = unfenced.indexOf(open);
  const end = unfenced.lastIndexOf(close);
  if (start === -1 || end <= start) {
    throw new Invalid(`the answer contains no JSON ${open === '[' ? 'array' : 'object'}`);
  }
  try {
    return JSON.parse(unfenced.slice(start, end + 1));
  } catch (error) {
    throw new Invalid(`the JSON does not parse: ${(error as Error).message}`);
  }
}

/** The first few schema problems as one line, e.g. "0.vague: expected boolean". */
export function schemaProblems(error: z.ZodError): string {
  return error.issues
    .slice(0, 5)
    .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
    .join('; ');
}

export interface AskValidatedOptions<T> {
  ask: Ask;
  request: AskClaudeRequest;
  /** Turns the answer into a value, or throws `Invalid` to ask once more. */
  validate: (answer: string) => T | Promise<T>;
  /** Errors from `validate` that mean "ask again". Anything else is rethrown at once. */
  Invalid: ErrorClass;
  /** What the retry asks for, e.g. "the corrected JSON array". */
  expected: string;
  /** Prefix for the error thrown when the retry is invalid too. */
  giveUp: string;
}

/** Asks, validates, and on an invalid answer retries exactly once with the reason and the previous answer. */
export async function askValidated<T>({
  ask,
  request,
  validate,
  Invalid,
  expected,
  giveUp,
}: AskValidatedOptions<T>): Promise<T> {
  const first = await ask(request);
  try {
    return await validate(first);
  } catch (error) {
    if (!(error instanceof Invalid)) throw error;

    const second = await ask({
      ...request,
      label: request.label && `${request.label} (retry)`,
      prompt: `${request.prompt}

Your previous answer was not usable: ${error.message}.
Previous answer:
<<<
${first}
>>>
Reply again with only ${expected}.`,
    });
    try {
      return await validate(second);
    } catch (retryError) {
      if (!(retryError instanceof Invalid)) throw retryError;
      throw new Invalid(`${giveUp} after one retry: ${retryError.message}`);
    }
  }
}
