import { LEVELS } from '@qa/shared/settings';
import type { Level } from '@qa/shared/settings';
import { parse } from 'yaml';
import { z } from 'zod';
import type { Strictness } from './findings';
import { LOW_PRIORITY } from './gate';
import { matchesAny } from './glob';

/**
 * Review levels: how much effort one PR review gets. This file holds the
 * fixed profiles, the risk score that picks an automatic level, the PR's own
 * request, and the rule that settles all of them. No model calls.
 */

export interface LevelProfile {
  /** Key of `config.models`. */
  model: 'parse' | 'repair';
  verifyModel: 'parse' | 'repair';
  strictness: Strictness;
  maxInline: number;
  /** Further capped by `usage.maxPerRun` and the monthly budget. */
  maxCalls: number;
  /** Most model turns per call with tools; a call that runs out is retried once without tools. */
  maxTurns: number;
  /** The context pack (Phase 1): off until the eval shows it helps. */
  context: ContextProfile;
}

export interface ContextProfile {
  mode: 'off' | 'pack';
  /** Tokens per reviewer call for the diff and the packed context together. */
  maxTokens: number;
  callersPerSymbol: number;
  testsPerSymbol: number;
  /** Tokens for the repo map in the system prompt (only with the code graph). */
  repoMapTokens: number;
  /** Base commits read for co-change hints; 0: none. */
  historyCommits: number;
}

export const LEVEL_PROFILES: Record<Level, LevelProfile> = {
  low: {
    model: 'parse',
    verifyModel: 'parse',
    strictness: 'low',
    maxInline: 3,
    maxCalls: 2,
    maxTurns: 8,
    context: {
      mode: 'off',
      maxTokens: 20_000,
      callersPerSymbol: 2,
      testsPerSymbol: 1,
      repoMapTokens: 0,
      historyCommits: 0,
    },
  },
  medium: {
    model: 'repair',
    verifyModel: 'parse',
    strictness: 'medium',
    maxInline: 10,
    maxCalls: 10,
    maxTurns: 16,
    context: {
      mode: 'off',
      maxTokens: 40_000,
      callersPerSymbol: 4,
      testsPerSymbol: 2,
      repoMapTokens: 1_000,
      historyCommits: 300,
    },
  },
  high: {
    model: 'repair',
    verifyModel: 'repair',
    strictness: 'high',
    maxInline: 50,
    maxCalls: 25,
    maxTurns: 30,
    context: {
      mode: 'off',
      maxTokens: 70_000,
      callersPerSymbol: 6,
      testsPerSymbol: 3,
      repoMapTokens: 1_500,
      historyCommits: 500,
    },
  },
};

export const LEVEL_CONFIG_FILE = '.verdictqa/config.yml';

const rank = (level: Level) => LEVELS.indexOf(level);
const higher = (a: Level, b: Level) => (rank(a) >= rank(b) ? a : b);

export interface PathRule {
  match: string[];
  level: Level;
  enforce: boolean;
}

const configSchema = z.looseObject({
  review: z
    .looseObject({
      paths: z
        .array(
          z.object({
            match: z.array(z.string()).min(1),
            level: z.enum(LEVELS),
            enforce: z.boolean().optional(),
          }),
        )
        .optional(),
    })
    .optional(),
});

/** Reads `review.paths` from the repo's config file; a bad file means no rules plus a message. */
export function parsePathRules(yamlText: string | undefined): {
  rules: PathRule[];
  error?: string;
} {
  if (yamlText === undefined) return { rules: [] };
  try {
    const config = configSchema.parse(parse(yamlText) ?? {});
    const rules = (config.review?.paths ?? []).map((rule) => ({
      match: rule.match,
      level: rule.level,
      enforce: rule.enforce ?? false,
    }));
    return { rules };
  } catch (error) {
    const problem =
      error instanceof z.ZodError
        ? `${error.issues[0]?.path.join('.') || 'file'}: ${error.issues[0]?.message}`
        : error instanceof Error
          ? error.message.split('\n')[0]
          : String(error);
    return { rules: [], error: `${LEVEL_CONFIG_FILE} is not valid: ${problem}` };
  }
}

export interface RiskScore {
  score: number;
  level: Level;
  reasons: string[];
}

/** Migrations, schemas, env files and API contracts: a slip here reaches every caller. */
const CONTRACT =
  /(^|\/)(migrations?)\/|\.sql$|(^|\/)schema\.[a-z]+$|(^|\/)\.env|(^|\/)(openapi|swagger)[^/]*\.(ya?ml|json)$|\.proto$|\.graphql$/i;

/** A path in a reason, in backticks so GitHub shows it literally (none can be inside it). */
const quote = (path: string) => '`' + path.replaceAll('`', '') + '`';

/** Picks an automatic level from the changed paths. Each signal counts once. */
export function scoreRisk(paths: string[], rules: PathRule[]): RiskScore {
  if (paths.length === 0) return { score: 0, level: 'low', reasons: ['nothing to review'] };

  let score = 0;
  const reasons: string[] = [];
  for (const level of ['high', 'medium'] as const) {
    const patterns = rules.filter((rule) => rule.level === level).flatMap((rule) => rule.match);
    const hit = paths.find((path) => matchesAny(path, patterns));
    if (hit) {
      score += level === 'high' ? 5 : 2;
      reasons.push(`touches ${quote(hit)} (${level} path rule)`);
    }
  }

  const contract = paths.find((path) => CONTRACT.test(path));
  if (contract) {
    score += 3;
    reasons.push(`changes a schema, migration or config contract (${quote(contract)})`);
  }

  const lowPatterns = rules.filter((rule) => rule.level === 'low').flatMap((rule) => rule.match);
  const code = paths.filter(
    (path) => CONTRACT.test(path) || (!LOW_PRIORITY.test(path) && !matchesAny(path, lowPatterns)),
  );
  if (code.length > 0) {
    score += 2;
    reasons.push(`changes code in ${code.length} ${code.length === 1 ? 'file' : 'files'}`);
  } else {
    score -= 3;
    reasons.push('only docs, tests, styles or data changed');
  }

  return { score, level: score <= 1 ? 'low' : score <= 5 ? 'medium' : 'high', reasons };
}

/** The highest level among enforced rules that match; a PR cannot be reviewed below it. */
export function enforcedFloor(paths: string[], rules: PathRule[]): Level | undefined {
  let floor: Level | undefined;
  for (const rule of rules) {
    if (!rule.enforce || !paths.some((path) => matchesAny(path, rule.match))) continue;
    floor = floor ? higher(floor, rule.level) : rule.level;
  }
  return floor;
}

export type RequestSource = 'label' | 'description' | 'comment';

export interface LevelRequest {
  level: Level;
  source: RequestSource;
  note?: string;
}

/** A label that asks for a level, such as `verdictqa:high`. */
export const LEVEL_LABEL = /^verdictqa:(low|medium|high)$/i;
const DESCRIPTION_LINE = /^[ \t]*VerdictQA:[ \t]*(low|medium|high)[ \t]*$/im;

/** What the PR asks for: a comment wins over a label, a label over the description. */
export function pickRequest(input: {
  comment?: Level;
  labels: string[];
  description: string;
}): LevelRequest | undefined {
  if (input.comment) return { level: input.comment, source: 'comment' };

  const labelled = input.labels
    .map((label) => LEVEL_LABEL.exec(label.trim())?.[1]?.toLowerCase() as Level | undefined)
    .filter((level): level is Level => level !== undefined);
  if (labelled.length > 0) {
    const level = labelled.reduce(higher);
    const many = new Set(labelled).size > 1;
    return many
      ? { level, source: 'label', note: 'two level labels, used the highest' }
      : { level, source: 'label' };
  }

  const line = DESCRIPTION_LINE.exec(input.description)?.[1];
  return line ? { level: line.toLowerCase() as Level, source: 'description' } : undefined;
}

export interface LevelSettings {
  maxLevel: Level;
  minLevel: Level;
  autoLevel: boolean;
  allowPrRequests: boolean;
}

export interface Resolution {
  level: Level;
  source: string;
  requested?: Level;
  notes: string[];
}

/**
 * Precedence, strongest first: the repo maximum (never exceeded), the repo
 * minimum and enforced path floor, the PR's request, the automatic level.
 * If the floor is above the maximum, the maximum wins.
 */
export function resolveLevel(input: {
  request?: LevelRequest;
  auto: Level;
  floor?: Level;
  settings: LevelSettings;
}): Resolution {
  const { settings } = input;
  const notes: string[] = [];
  let level: Level;
  let source: string;
  let requested: Level | undefined;

  if (input.request && settings.allowPrRequests) {
    level = input.request.level;
    source = input.request.source;
    requested = level;
    if (input.request.note) notes.push(input.request.note);
  } else {
    if (input.request) notes.push('PR requests are off in the repo settings');
    level = settings.autoLevel ? input.auto : settings.maxLevel;
    source = settings.autoLevel ? 'auto' : 'repo';
  }

  const floor = input.floor ? higher(settings.minLevel, input.floor) : settings.minLevel;
  if (rank(floor) > rank(level)) {
    level = floor;
    source += '+floor';
    const fromPath = input.floor !== undefined && rank(input.floor) >= rank(settings.minLevel);
    notes.push(fromPath ? 'raised by an enforced path rule' : 'raised to the repo minimum');
  }

  if (rank(level) > rank(settings.maxLevel)) {
    level = settings.maxLevel;
    source += '+capped';
    notes.push('capped at the repo maximum');
  }

  return requested ? { level, source, requested, notes } : { level, source, notes };
}
