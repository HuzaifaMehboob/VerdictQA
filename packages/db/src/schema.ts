import { sql } from 'drizzle-orm';
import { index, integer, real, sqliteTable, text } from 'drizzle-orm/sqlite-core';

/**
 * The QA agent's database (QA-17). One row per repo the GitHub App is
 * installed on, per queued job, per test run, per criterion result and per
 * stored artifact.
 */

const timestamps = {
  createdAt: text('created_at')
    .notNull()
    .default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
};

/** A repository the GitHub App can comment on. */
export const repos = sqliteTable('repos', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  /** owner/name */
  name: text('name').notNull().unique(),
  installationId: integer('installation_id').notNull(),
  /**
   * Whether the agent runs on this repo; the worker skips disabled repos. New repos
   * are inserted switched off (see upsertRepo) until someone turns them on in the dashboard.
   */
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  ...timestamps,
});

/** A test run waiting for, or taken by, the worker (moved from week 6's plain SQLite table). */
export const jobs = sqliteTable('jobs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  repoId: integer('repo_id')
    .notNull()
    .references(() => repos.id),
  pr: integer('pr').notNull(),
  sha: text('sha').notNull(),
  /** Missing when the PR has no Jira key: the worker then posts a "no ticket" comment. */
  ticket: text('ticket'),
  status: text('status', { enum: ['queued', 'running', 'done', 'failed'] })
    .notNull()
    .default('queued'),
  /** How many times the worker has started this job. */
  attempts: integer('attempts').notNull().default(0),
  /** The URL the tests ran against, once known. */
  url: text('url'),
  error: text('error'),
  ...timestamps,
  updatedAt: text('updated_at').notNull(),
});

/** One run of a ticket's tests against a URL. */
export const runs = sqliteTable('runs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  jobId: integer('job_id').references(() => jobs.id),
  repoId: integer('repo_id')
    .notNull()
    .references(() => repos.id),
  pr: integer('pr').notNull(),
  ticket: text('ticket').notNull(),
  sha: text('sha').notNull(),
  url: text('url').notNull(),
  status: text('status', { enum: ['running', 'finished', 'crashed'] })
    .notNull()
    .default('running'),
  /** The engine's run id, which is also the name of its folder under runs/. */
  engineRunId: text('engine_run_id'),
  usageCalls: integer('usage_calls'),
  usageTokens: integer('usage_tokens'),
  usageCostUsd: real('usage_cost_usd'),
  /** Calls, tokens and cost per step (parse, plan, repair, summarize), as JSON. */
  usageByStep: text('usage_by_step', { mode: 'json' }).$type<
    Record<string, { calls: number; tokens: number; costUsd: number }>
  >(),
  /** Counts over the run's results, kept on the run so the runs list can filter on them. */
  total: integer('total'),
  passed: integer('passed'),
  realBugs: integer('real_bugs'),
  attention: integer('attention'),
  /** passed, real_bug or attention once finished; crashed runs have status 'crashed'. */
  outcome: text('outcome', { enum: ['passed', 'real_bug', 'attention'] }),
  /** The spec file the run used (after any repair), for showing each criterion's test code. */
  specSource: text('spec_source'),
  error: text('error'),
  startedAt: text('started_at').notNull(),
  finishedAt: text('finished_at'),
});

/** One criterion's outcome in a run. */
export const results = sqliteTable('results', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  runId: integer('run_id')
    .notNull()
    .references(() => runs.id, { onDelete: 'cascade' }),
  criterionId: text('criterion_id'),
  text: text('text').notNull(),
  status: text('status', { enum: ['pass', 'fail', 'skip'] }).notNull(),
  verdict: text('verdict', { enum: ['real_bug', 'broken_test', 'unknown'] }),
  reason: text('reason'),
  repaired: integer('repaired', { mode: 'boolean' }),
  durationMs: integer('duration_ms').notNull(),
});

/** A file a run produced, such as a failure screenshot or trace. */
export const artifacts = sqliteTable('artifacts', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  runId: integer('run_id')
    .notNull()
    .references(() => runs.id, { onDelete: 'cascade' }),
  resultId: integer('result_id').references(() => results.id, { onDelete: 'cascade' }),
  type: text('type', { enum: ['screenshot', 'trace'] }).notNull(),
  /** Relative to the repo root. */
  path: text('path').notNull(),
});

/**
 * Credentials the agent needs, such as the Jira API token (QA-20). Values are
 * encrypted with AES-256-GCM (ENCRYPTION_KEY) before they are saved; only
 * CredentialStore decrypts them, when they are used.
 */
export const credentials = sqliteTable('credentials', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull().unique(),
  /** `v1:<iv>:<tag>:<data>` from encryptSecret; never the plain value. */
  encryptedValue: text('encrypted_value').notNull(),
  updatedAt: text('updated_at').notNull(),
});

/**
 * Dashboard login sessions (QA-21). The cookie holds a random id; only its
 * SHA-256 hash is stored, so the table alone cannot be used to log in. The
 * user's GitHub token is encrypted like other credentials.
 */
export const sessions = sqliteTable('sessions', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  tokenHash: text('token_hash').notNull().unique(),
  githubUserId: integer('github_user_id').notNull(),
  login: text('login').notNull(),
  avatarUrl: text('avatar_url'),
  /** The user's GitHub access token (for listing their installations), encrypted. */
  encryptedGithubToken: text('encrypted_github_token').notNull(),
  expiresAt: text('expires_at').notNull(),
  ...timestamps,
});

/** Dashboard settings per repo (QA-25), validated with repoSettingsSchema from @qa/shared. */
export const repoSettings = sqliteTable('repo_settings', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  repoId: integer('repo_id')
    .notNull()
    .unique()
    .references(() => repos.id, { onDelete: 'cascade' }),
  settings: text('settings', { mode: 'json' }).notNull(),
  updatedAt: text('updated_at').notNull(),
  /** GitHub login of whoever saved them last. */
  updatedBy: text('updated_by'),
});

/** The overview stored on a review (a twin of `StoredOverview` in @qa/review, which this package must not import). */
export interface StoredOverviewRow {
  source: 'model' | 'fallback';
  summary: string;
  changes: { files: string[]; description: string }[];
  diagram: { type: 'sequenceDiagram' | 'flowchart'; title: string; source: string } | null;
  files: Record<string, string>;
  /** The open findings the comment listed, for the next review to carry on unchanged files. */
  open?: {
    path: string;
    line: number;
    severity: 'P0' | 'P1' | 'P2';
    kind: string;
    title: string;
    body: string;
    inline: boolean;
  }[];
}

/**
 * A code review of a PR (week 13), queued by the `verdictqa-review` label or an
 * `@verdictqa review` comment. Its own queue, apart from the QA jobs, so the two
 * flows never get in each other's way.
 */
export const reviews = sqliteTable('reviews', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  repoId: integer('repo_id')
    .notNull()
    .references(() => repos.id),
  pr: integer('pr').notNull(),
  /**
   * What asked for it: the label, an `@verdictqa review` comment, a push to a
   * labelled PR, or the PR closing ('closed' records feedback, posts nothing).
   */
  trigger: text('trigger', { enum: ['label', 'comment', 'push', 'closed'] }).notNull(),
  status: text('status', { enum: ['queued', 'running', 'done', 'failed'] })
    .notNull()
    .default('queued'),
  attempts: integer('attempts').notNull().default(0),
  /** The commit that was reviewed; known once the worker has read the PR. */
  headSha: text('head_sha'),
  /** The review's summary, as posted. */
  summary: text('summary'),
  /** 0 (do not merge) to 5 (safe to merge), from the reviewer. */
  confidence: integer('confidence'),
  /** One line on why the confidence is what it is. */
  confidenceReason: text('confidence_reason'),
  /** The PR overview (summary, changes table, diagram, per-file notes) the comment was built from. */
  overview: text('overview', { mode: 'json' }).$type<StoredOverviewRow>(),
  /**
   * A hash of each reviewable file's diff at this commit. The next review of
   * the PR skips files whose hash is unchanged (week 14).
   */
  fileHashes: text('file_hashes', { mode: 'json' }).$type<Record<string, string>>(),
  /** Link to the GitHub review (or to the comment explaining why none was posted). */
  reviewUrl: text('review_url'),
  usageCalls: integer('usage_calls'),
  usageTokens: integer('usage_tokens'),
  usageCostUsd: real('usage_cost_usd'),
  /** Every model call of the review (step, model, tokens by kind, turns, cost), as JSON. */
  usageDetail: text('usage_detail', { mode: 'json' }).$type<ReviewCallUsage[]>(),
  /** The level asked for in an `@verdictqa review <level>` comment, for this run only. */
  requestedLevel: text('requested_level'),
  /** The level the review ran at, and where it came from (auto, label, comment, ... plus +floor/+capped). */
  level: text('level'),
  levelSource: text('level_source'),
  /** The risk score and reasons behind an automatic level. */
  autoScore: integer('auto_score'),
  autoReasons: text('auto_reasons', { mode: 'json' }).$type<string[]>(),
  error: text('error'),
  ...timestamps,
  updatedAt: text('updated_at').notNull(),
  finishedAt: text('finished_at'),
});

/** One model call of a review, as the engine's usage meter reports it. */
export interface ReviewCallUsage {
  step: string;
  label?: string;
  model: string;
  durationMs: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheCreation: number;
  turns?: number;
  costUsd: number;
}

/** One issue a review found in the diff. */
export const findings = sqliteTable('findings', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  reviewId: integer('review_id')
    .notNull()
    .references(() => reviews.id, { onDelete: 'cascade' }),
  path: text('path').notNull(),
  line: integer('line').notNull(),
  /** P0 must fix (breaks or is unsafe), P1 should fix, P2 worth a look. */
  severity: text('severity', { enum: ['P0', 'P1', 'P2'] }).notNull(),
  title: text('title').notNull(),
  body: text('body').notNull(),
  /** A replacement for the commented line, posted as a GitHub suggestion. */
  suggestion: text('suggestion'),
  /** The finding's type from a fixed list (e.g. missing-await), for team feedback. */
  kind: text('kind'),
  /** The inline comment on GitHub, for reading its reactions. */
  commentId: integer('comment_id'),
  /** 👍 and 👎 reactions on the comment, last read from GitHub. */
  thumbsUp: integer('thumbs_up').notNull().default(0),
  thumbsDown: integer('thumbs_down').notNull().default(0),
  /** Whether a later commit of the PR changed the finding's file (set when the PR closes). */
  addressed: integer('addressed', { mode: 'boolean' }),
  /** Posted as an inline comment on its line; otherwise listed in the summary. */
  inline: integer('inline', { mode: 'boolean' }).notNull(),
  ...timestamps,
});

/**
 * Who reacted 👍/👎 to a finding's comment, and when: turning a kind off needs
 * several people and recent reactions, not just the counts on `findings`.
 * Replaced as a whole each time the reactions are read from GitHub.
 */
export const findingReactions = sqliteTable(
  'finding_reactions',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    findingId: integer('finding_id')
      .notNull()
      .references(() => findings.id, { onDelete: 'cascade' }),
    /** GitHub login of the person who reacted. */
    user: text('user').notNull(),
    content: text('content', { enum: ['+1', '-1'] }).notNull(),
    /** When the reaction was made on GitHub (ISO time). */
    at: text('at').notNull(),
  },
  (table) => [index('finding_reactions_finding_idx').on(table.findingId)],
);
export * from './graph-schema';
