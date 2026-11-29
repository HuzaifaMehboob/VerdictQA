import { z } from 'zod';

/**
 * The parts of the config a team can change per repo from the dashboard
 * (QA-25): models per step, the usage cap, test URLs and smoke pages. Shared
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
