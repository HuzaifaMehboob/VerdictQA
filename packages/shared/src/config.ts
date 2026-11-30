import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import {
  modelsSchema,
  reviewSettingsSchema,
  smokeSchema,
  usageSchema,
  type RepoSettings,
} from './settings';

export const CONFIG_FILE_NAME = 'qa.config.yaml';

/**
 * Shape of `qa.config.yaml`. Secrets never live in this file; they come from
 * environment variables (see {@link loadSecrets}).
 */
export const configSchema = z
  .object({
    models: modelsSchema,
    usage: usageSchema,
    /** How usage is shown in the dashboard: 1 credit = `valueUsd` of model usage at list price. */
    credits: z
      .object({ valueUsd: z.number().positive('must be more than 0') })
      .strict()
      .default({ valueUsd: 0.1 }),
    target: z
      .object({
        stagingUrl: z.url({ protocol: /^https?$/ }).optional(),
        /** URLs (origin, optionally with a path) that must never get the full test run. */
        productionUrls: z.array(z.url({ protocol: /^https?$/ })).default([]),
        allowProduction: z.boolean().default(false),
      })
      .strict()
      .default({ productionUrls: [], allowProduction: false }),
    /** Smoke mode (`qa run --smoke`): pages that are only opened and checked, never clicked or typed in. */
    smoke: smokeSchema.default({ pages: ['/'] }),
    /** Code review defaults; each repo can override them in the dashboard. */
    review: reviewSettingsSchema.prefault({}),
    jira: z
      .object({
        baseUrl: z.url({ protocol: /^https?$/ }).transform((url) => url.replace(/\/+$/, '')),
        email: z.email(),
      })
      .strict(),
  })
  .strict();

export type QaConfigInput = z.input<typeof configSchema>;
export type QaConfig = z.output<typeof configSchema>;

export interface QaSecrets {
  /** From `JIRA_API_TOKEN`. Optional here; commands that call Jira check for it. */
  jiraApiToken?: string;
}

export interface LoadedConfig extends QaConfig {
  secrets: QaSecrets;
  /** Absolute path of the file the config was read from. */
  source: string;
}

export class ConfigError extends Error {
  override name = 'ConfigError';
}

/** Turns Zod issues into one readable line per problem, e.g. `jira.email: Required`. */
function formatIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const where = issue.path.length > 0 ? issue.path.join('.') : '(root)';
      return `  - ${where}: ${issue.message}`;
    })
    .join('\n');
}

/** Validates an already-parsed config object. Throws {@link ConfigError} with every problem listed. */
export function parseConfig(input: unknown, source = CONFIG_FILE_NAME): QaConfig {
  const result = configSchema.safeParse(input ?? {});
  if (!result.success) {
    throw new ConfigError(`Invalid config in ${source}:\n${formatIssues(result.error)}`);
  }
  return result.data;
}

export function loadSecrets(env: NodeJS.ProcessEnv = process.env): QaSecrets {
  const token = env.JIRA_API_TOKEN?.trim();
  return token ? { jiraApiToken: token } : {};
}

/** Walks up from `startDir` looking for `qa.config.yaml`. */
export function findConfigFile(startDir: string = process.cwd()): string | undefined {
  let dir = path.resolve(startDir);
  for (;;) {
    const candidate = path.join(dir, CONFIG_FILE_NAME);
    if (existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

export interface LoadConfigOptions {
  /** Explicit config file. Defaults to `$QA_CONFIG`, then the nearest `qa.config.yaml`. */
  path?: string;
  /** Directory to start searching from. Defaults to `process.cwd()`. */
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

/** Reads `qa.config.yaml`, validates it, and adds secrets from the environment. */
/**
 * The config a run of one repo uses: the repo's saved dashboard settings over
 * qa.config.yaml. allowProduction always comes from the file.
 */
export function withRepoSettings(config: QaConfig, settings: RepoSettings | undefined): QaConfig {
  if (!settings) return config;
  return {
    ...config,
    models: settings.models,
    usage: settings.usage,
    target: { ...settings.target, allowProduction: config.target.allowProduction },
    smoke: settings.smoke,
    review: settings.review,
  };
}

/** The repo-settings part of a config, to prefill the dashboard form. */
export function repoSettingsFrom(config: QaConfig): RepoSettings {
  return {
    models: config.models,
    usage: config.usage,
    target: {
      ...(config.target.stagingUrl && { stagingUrl: config.target.stagingUrl }),
      productionUrls: config.target.productionUrls,
    },
    smoke: config.smoke,
    review: config.review,
  };
}

export function loadConfig(options: LoadConfigOptions = {}): LoadedConfig {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const explicit = options.path ?? env.QA_CONFIG;
  const file = explicit ? path.resolve(cwd, explicit) : findConfigFile(cwd);

  if (!file) {
    throw new ConfigError(
      `No ${CONFIG_FILE_NAME} found in ${cwd} or any parent folder. ` +
        `Copy qa.config.example.yaml to ${CONFIG_FILE_NAME} and fill it in.`,
    );
  }
  if (!existsSync(file)) {
    throw new ConfigError(`Config file not found: ${file}`);
  }

  let raw: unknown;
  try {
    raw = parseYaml(readFileSync(file, 'utf8'));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new ConfigError(`Could not parse ${file} as YAML: ${reason}`);
  }

  return { ...parseConfig(raw, file), secrets: loadSecrets(env), source: file };
}
