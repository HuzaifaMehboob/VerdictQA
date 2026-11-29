import { z } from 'zod';

/** Injection token for the API's {@link ApiEnv}. */
export const API_ENV = Symbol('API_ENV');

export interface ApiEnv {
  port: number;
  /** The GitHub App's webhook secret, used to check X-Hub-Signature-256. */
  webhookSecret: string;
}

const schema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),
  GITHUB_WEBHOOK_SECRET: z.string({ error: 'is not set' }).trim().min(1, 'is not set'),
});

/** Reads the API's settings from environment variables (and .env, loaded by the caller). */
export function parseApiEnv(env: NodeJS.ProcessEnv): ApiEnv {
  const result = schema.safeParse(env);
  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    throw new Error(
      `Invalid API settings:\n${problems}\nSet them in .env (see .env.example) or the environment.`,
    );
  }
  return { port: result.data.PORT, webhookSecret: result.data.GITHUB_WEBHOOK_SECRET };
}
