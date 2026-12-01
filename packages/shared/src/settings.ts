import { z } from 'zod';

/**
 * The parts of the config a team can change per repo from the dashboard
 * (QA-25): models per step, the usage cap, test URLs, smoke pages and code
 * review (week 15). Shared
 * by qa.config.yaml, the API and the dashboard form, so all three validate the
 * same way. No Node imports here: the dashboard bundles this file
 * (`@qa/shared/settings`).
 */

const httpUrl = z.url({ protocol: /^https?$/, error: 'must be an http(s) URL' });
const modelName = z.string().trim().min(1, 'must be a model name, for example "claude-sonnet-5-5"');

export const modelsSchema = z
  .object({ parse: modelName, plan: modelName, repair: modelName, summarize: modelName })
  .strict();

export const usageSchema = z
  .object({ maxPerRun: z.number().int('must be a whole number').positive('must be at least 1') })
  .strict();

export const smokeSchema = z
  .object({
    pages: z
      .array(z.string().trim().startsWith('/', 'must be a path such as "/" or "/items"'))
      .min(1, 'list at least one page')
      .default(['/']),
  })
  .strict();

export const LEVELS = ['low', 'medium', 'high'] as const;
export type Level = (typeof LEVELS)[number];

export const STRICTNESS = ['low', 'medium', 'high'] as const;
export type Strictness = (typeof STRICTNESS)[number];

/**
 * Code review settings (week 15). Every field has a default, so configs and
 * saved settings from before week 15 keep working. A review still needs the
 * repo switched on and a trigger (label, comment, or a push while labelled).
 */
export const reviewSettingsSchema = z
  .object({
    /** Off: no code reviews for the repo, whatever triggers them. */
    enabled: z.boolean().default(true),
    /** Review new commits while the PR has the verdictqa-review label. */
    onPush: z.boolean().default(true),
    /** low: only P0 inline · medium: P0 and P1 · high: everything, P2 too. */
    strictness: z.enum(STRICTNESS).default('medium'),
    maxInline: z
      .number()
      .int('must be a whole number')
      .min(1, 'must be at least 1')
      .max(50, 'must be at most 50')
      .default(10),
    /** Globs (`docs/**`, `*.sql`) for files the reviewer never reads. */
    ignorePaths: z.array(z.string().trim().min(1, 'must not be empty')).default([]),
    /** Most review model calls per calendar month for the repo; no limit when missing. */
    monthlyCalls: z
      .number()
      .int('must be a whole number')
      .positive('must be at least 1')
      .optional(),
  })
  .strict();

export type ReviewSettings = z.output<typeof reviewSettingsSchema>;

/**
 * Settings saved per repo. `target.allowProduction` is deliberately not here:
 * testing production can only be switched on in qa.config.yaml, never from the dashboard.
 */
export const repoSettingsSchema = z
  .object({
    models: modelsSchema,
    usage: usageSchema,
    target: z
      .object({
        stagingUrl: httpUrl.optional(),
        productionUrls: z.array(httpUrl).default([]),
      })
      .strict(),
    smoke: smokeSchema,
    // prefault: an object missing here is parsed, so it gets every field's default.
    review: reviewSettingsSchema.prefault({}),
  })
  .strict();

export type RepoSettings = z.output<typeof repoSettingsSchema>;
export type RepoSettingsInput = z.input<typeof repoSettingsSchema>;

/** Field path → first error message, for showing next to form fields. */
export function settingsErrors(error: z.ZodError): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.join('.');
    errors[key] ??= issue.message;
  }
  return errors;
}
