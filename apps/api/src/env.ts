import { readFileSync } from 'node:fs';
import path from 'node:path';
import { encryptionKeyFrom } from '@qa/shared';
import { z } from 'zod';

/** Injection token for the API's {@link ApiEnv}. */
export const API_ENV = Symbol('API_ENV');

export interface ApiEnv {
  port: number;
  /** Address to listen on: 127.0.0.1 locally, 0.0.0.0 inside Docker. */
  host: string;
  /** The repo root (where qa.config.yaml is); stored artifact paths are relative to it. */
  root: string;
  /** The GitHub App's webhook secret, used to check X-Hub-Signature-256. */
  webhookSecret: string;
  /** SQLite file shared by the API (adds jobs) and the worker (runs them). */
  dbPath: string;
  /** Run folders (screenshots, results) the worker writes and GET /artifacts serves. */
  artifactsDir: string;
  /** GitHub login for the dashboard; missing when GITHUB_CLIENT_ID is not set. */
  dashboard?: DashboardEnv;
}

export interface DashboardEnv {
  /** The GitHub App's OAuth client id and secret. */
  clientId: string;
  clientSecret: string;
  /** Where the dashboard runs; login and logout redirect there. */
  webUrl: string;
  /** For the "Install App" link: https://github.com/apps/<slug>/installations/new */
  appSlug?: string;
  /** Encrypts the users' GitHub tokens in the sessions table. */
  encryptionKey: Buffer;
}

export interface WorkerEnv {
  dbPath: string;
  artifactsDir: string;
  /** Where the API can be reached; PR comments link screenshots to <publicUrl>/artifacts/... */
  publicUrl: string;
  /** From ENCRYPTION_KEY; turns on encrypted stored credentials. */
  encryptionKey?: Buffer;
  github: { appId: string; privateKey: string };
  /** Finds each PR's preview deployment. Without a token, runs use target.stagingUrl. */
  vercel?: { token: string; project: string; team?: string };
  /** Read tickets from this Markdown file instead of Jira (relative to the repo root). */
  ticketsFile?: string;
}

const required = z.string({ error: 'is not set' }).trim().min(1, 'is not set');
const optional = z
  .string()
  .trim()
  .optional()
  .transform((value) => value || undefined);

const apiSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),
  HOST: z.string().trim().default('127.0.0.1'),
  GITHUB_WEBHOOK_SECRET: required,
  QA_DB_PATH: optional,
  QA_ARTIFACTS_DIR: optional,
  GITHUB_CLIENT_ID: optional,
  GITHUB_CLIENT_SECRET: optional,
  GITHUB_APP_SLUG: optional,
  WEB_URL: z.url({ protocol: /^https?$/ }).default('http://localhost:3001'),
});

const workerSchema = z
  .object({
    QA_DB_PATH: optional,
    QA_ARTIFACTS_DIR: optional,
    PORT: z.coerce.number().int().positive().default(3000),
    PUBLIC_URL: z.url({ protocol: /^https?$/ }).optional(),
    GITHUB_APP_ID: required,
    GITHUB_PRIVATE_KEY_PATH: required,
    VERCEL_TOKEN: optional,
    VERCEL_PROJECT: optional,
    VERCEL_TEAM: optional,
    QA_TICKETS_FILE: optional,
  })
  .refine((env) => !env.VERCEL_TOKEN || env.VERCEL_PROJECT, {
    path: ['VERCEL_PROJECT'],
    message: 'is needed when VERCEL_TOKEN is set (the Vercel project name, e.g. verdictqa)',
  });

function parse<T extends z.ZodType>(schema: T, env: NodeJS.ProcessEnv, what: string): z.output<T> {
  const result = schema.safeParse(env);
  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    throw new Error(
      `Invalid ${what} settings:\n${problems}\nSet them in .env (see .env.example) or the environment.`,
    );
  }
  return result.data;
}

export const dbPathFor = (root: string, value: string | undefined) =>
  path.resolve(root, value ?? path.join('data', 'qa.db'));
export const artifactsDirFor = (root: string, value: string | undefined) =>
  path.resolve(root, value ?? path.join('data', 'artifacts'));

/** Settings for the webhook server. `root` is the repo root (where qa.config.yaml is). */
export function parseApiEnv(env: NodeJS.ProcessEnv, root: string): ApiEnv {
  const data = parse(apiSchema, env, 'API');
  return {
    port: data.PORT,
    host: data.HOST,
    root,
    webhookSecret: data.GITHUB_WEBHOOK_SECRET,
    dbPath: dbPathFor(root, data.QA_DB_PATH),
    artifactsDir: artifactsDirFor(root, data.QA_ARTIFACTS_DIR),
    ...(data.GITHUB_CLIENT_ID && { dashboard: dashboardEnv(data, env) }),
  };
}

function dashboardEnv(data: z.output<typeof apiSchema>, env: NodeJS.ProcessEnv): DashboardEnv {
  if (!data.GITHUB_CLIENT_SECRET) {
    throw new Error('GITHUB_CLIENT_SECRET is needed with GITHUB_CLIENT_ID (dashboard login).');
  }
  return {
    clientId: data.GITHUB_CLIENT_ID!,
    clientSecret: data.GITHUB_CLIENT_SECRET,
    webUrl: data.WEB_URL.replace(/\/+$/, ''),
    ...(data.GITHUB_APP_SLUG && { appSlug: data.GITHUB_APP_SLUG }),
    encryptionKey: encryptionKeyFrom(env),
  };
}

/** Settings for the worker, including the GitHub App's private key read from its file. */
export function parseWorkerEnv(env: NodeJS.ProcessEnv, root: string): WorkerEnv {
  const data = parse(workerSchema, env, 'worker');
  let privateKey: string;
  try {
    privateKey = readFileSync(path.resolve(root, data.GITHUB_PRIVATE_KEY_PATH), 'utf8');
  } catch {
    throw new Error(
      `GITHUB_PRIVATE_KEY_PATH points to ${data.GITHUB_PRIVATE_KEY_PATH}, which cannot be read.`,
    );
  }
  return {
    dbPath: dbPathFor(root, data.QA_DB_PATH),
    artifactsDir: artifactsDirFor(root, data.QA_ARTIFACTS_DIR),
    publicUrl: (data.PUBLIC_URL ?? `http://localhost:${data.PORT}`).replace(/\/+$/, ''),
    ...(env.ENCRYPTION_KEY?.trim() && { encryptionKey: encryptionKeyFrom(env) }),
    github: { appId: data.GITHUB_APP_ID, privateKey },
    vercel: data.VERCEL_TOKEN
      ? { token: data.VERCEL_TOKEN, project: data.VERCEL_PROJECT!, team: data.VERCEL_TEAM }
      : undefined,
    ticketsFile: data.QA_TICKETS_FILE,
  };
}
