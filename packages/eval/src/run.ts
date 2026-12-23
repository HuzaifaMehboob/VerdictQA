import {
  MaxTurnsError,
  type Ask,
  type AskClaudeRequest,
  type ClaudeAnswer,
  type TokenUsage,
} from '@qa/engine';
import type { ReviewContextSource } from '@qa/graph';
import {
  contextOptions,
  gateFiles,
  LEVEL_PROFILES,
  parseDiff,
  parseReviewAnswer,
  profileOptions,
  reviewDiff,
  type Finding,
  type ReviewResult,
} from '@qa/review';
import type { Entry } from './dataset';
import { PrUnavailableError, type FetchPr } from './fetch-pr';

/** One model call, as `askClaude` reports it: the harness needs its tokens, turns and reads. */
export type MeteredAsk = (request: AskClaudeRequest) => Promise<ClaudeAnswer>;

export type EvalLevel = keyof typeof LEVEL_PROFILES;

/**
 * The flows the harness can measure: the review as it is today (no context pack), with
 * the pack over text search, and with the pack over the code graph and its tools, which
 * is what a PR gets once a level turns the pack on.
 */
export const FLOWS = ['review', 'review-pack', 'review-graph'] as const;
export type Flow = (typeof FLOWS)[number];

/** Where a flow with the pack gets its code from, for one checked-out entry. */
export type ContextFor = (input: {
  flow: Exclude<Flow, 'review'>;
  entry: Entry;
  dir: string;
  changedPaths: string[];
}) => Promise<ReviewContextSource>;

export interface EvalFinding {
  path: string;
  line: number;
  severity: string;
  title: string;
  /** What the judge reads; missing in results saved before the judge existed. */
  body?: string;
  /** False when the verifier rejected it (or it was otherwise dropped before posting). */
  verified: boolean;
}

export interface EvalCall {
  label: string;
  tokens: TokenUsage;
  turns?: number;
  reads: string[];
  /** List price, as Claude Code reports it. */
  costUsd?: number;
  ms: number;
}

export interface EntryResult {
  id: string;
  status: 'ok' | 'unavailable' | 'failed';
  error?: string;
  findings: EvalFinding[];
  calls: EvalCall[];
  /** Wall-clock time of the review, not of fetching the PR. */
  ms: number;
  /** What the context pack did (flows with the pack only). */
  context?: ReviewResult['context'];
  /** Per known bug: the finding (its index) that describes it, by the judge's reading; null: none. */
  judged?: (number | null)[];
}

export interface RunEvalOptions {
  entries: Entry[];
  flow: Flow;
  level: EvalLevel;
  /** `config.models` from qa.config.yaml; the level's profile picks the keys. */
  models: { parse: string; repair: string };
  fetchPr: FetchPr;
  ask: MeteredAsk;
  workDir: string;
  log: (line: string) => void;
  contextFor: ContextFor;
  /** Results of an interrupted run: finished entries are kept, failed ones are reviewed again. */
  done?: EntryResult[];
  /** Called after every entry with all results so far, to save them. */
  onProgress?: (results: EntryResult[]) => Promise<void>;
}

/** Reviews failing in a row that mean the setup is broken (no login, usage limit), not the PRs. */
const MAX_FAILED_IN_A_ROW = 2;

/** The run stopped early; the results so far were passed to `onProgress`. */
export class EvalStoppedError extends Error {
  override name = 'EvalStoppedError';
}

/** Reviews each entry in turn. A PR that cannot be fetched or reviewed is recorded, and the run goes on. */
export async function runEval(options: RunEvalOptions): Promise<EntryResult[]> {
  const results: EntryResult[] = [];
  const done = new Map(
    (options.done ?? []).filter((result) => result.status !== 'failed').map((r) => [r.id, r]),
  );
  let failedInARow = 0;
  for (const [index, entry] of options.entries.entries()) {
    const kept = done.get(entry.id);
    if (kept) {
      results.push(kept);
      continue;
    }
    options.log(`[${index + 1}/${options.entries.length}] ${entry.id}`);
    const result = await runEntry(entry, options);
    if (result.error) options.log(`  ${result.status}: ${result.error}`);
    results.push(result);
    await options.onProgress?.(results);
    failedInARow = result.status === 'failed' ? failedInARow + 1 : 0;
    if (failedInARow >= MAX_FAILED_IN_A_ROW) {
      throw new EvalStoppedError(`${failedInARow} reviews failed in a row, last: ${result.error}`);
    }
  }
  return results;
}

async function runEntry(entry: Entry, options: RunEvalOptions): Promise<EntryResult> {
  const profile = LEVEL_PROFILES[options.level];
  const calls: EvalCall[] = [];
  const drafted: Finding[] = [];
  let fetched: { diff: string; dir: string };
  try {
    fetched = await options.fetchPr(
      entry,
      options.workDir,
      options.flow === 'review' ? 0 : profile.context.historyCommits,
    );
  } catch (error) {
    const status = error instanceof PrUnavailableError ? 'unavailable' : 'failed';
    return { id: entry.id, status, error: message(error), findings: [], calls, ms: 0 };
  }

  // Records every call; the review parts' own findings are kept to see what the verifier dropped.
  let callError: unknown;
  const ask: Ask = async (request) => {
    const answer = await options.ask(request).catch((error: unknown) => {
      if (!(error instanceof MaxTurnsError)) callError = error;
      throw error;
    });
    calls.push({
      label: request.label ?? request.step ?? 'call',
      tokens: answer.tokens,
      ...(answer.turns !== undefined && { turns: answer.turns }),
      reads: answer.reads ?? [],
      ...(answer.costUsd !== undefined && { costUsd: answer.costUsd }),
      ms: answer.durationMs,
    });
    // The verifier's calls are also step "review"; only the review parts carry findings.
    if (request.step === 'review' && !request.label?.startsWith('verify')) {
      try {
        drafted.push(...parseReviewAnswer(answer.text).findings);
      } catch {
        // An invalid answer is retried by the review; nothing to keep from it.
      }
    }
    return answer.text;
  };

  const started = performance.now();
  try {
    const { flow } = options;
    const changedPaths = gateFiles(parseDiff(fetched.diff)).files.map((file) => file.path);
    const where = { repoDir: fetched.dir, baseSha: entry.baseSha };
    const review = await reviewDiff({
      ...profileOptions(profile, options.models),
      diff: fetched.diff,
      title: entry.title,
      description: entry.description,
      ask,
      repoDir: fetched.dir,
      ...(flow !== 'review' && {
        context: contextOptions(profile, {
          ...(await options.contextFor({ flow, entry, dir: fetched.dir, changedPaths })),
          ...where,
        }),
      }),
      log: (line) => options.log(`  ${line}`),
    });
    // The review copes with a call that failed (a usage limit, a timeout), but its result
    // then measures the outage, not the flow: recorded as failed, so a resumed run repeats it.
    if (callError) throw callError;
    const ms = Math.round(performance.now() - started);
    const posted = [...review.inline, ...review.general];
    const findings = [
      ...posted.map((finding) => toEval(finding, true)),
      ...drafted
        .filter((finding) => !posted.some((kept) => same(kept, finding)))
        .map((finding) => toEval(finding, false)),
    ];
    return {
      id: entry.id,
      status: 'ok',
      findings,
      calls,
      ms,
      ...(review.context && { context: review.context }),
    };
  } catch (error) {
    const ms = Math.round(performance.now() - started);
    return { id: entry.id, status: 'failed', error: message(error), findings: [], calls, ms };
  }
}

const same = (a: Finding, b: Finding) =>
  a.path === b.path && a.line === b.line && a.title === b.title;

const toEval = (finding: Finding, verified: boolean): EvalFinding => ({
  path: finding.path,
  line: finding.line,
  severity: finding.severity,
  title: finding.title,
  body: finding.body,
  verified,
});

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
