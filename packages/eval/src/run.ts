import type { Ask, AskClaudeRequest, ClaudeAnswer, TokenUsage } from '@qa/engine';
import {
  gitContextSource,
  LEVEL_PROFILES,
  parseReviewAnswer,
  reviewDiff,
  type ContextSource,
  type Finding,
  type GitSourceOptions,
  type ReviewResult,
} from '@qa/review';
import type { Entry } from './dataset';
import { PrUnavailableError, type FetchPr } from './fetch-pr';

/** One model call, as `askClaude` reports it: the harness needs its tokens, turns and reads. */
export type MeteredAsk = (request: AskClaudeRequest) => Promise<ClaudeAnswer>;

export type EvalLevel = keyof typeof LEVEL_PROFILES;

/** The flows the harness can measure: today's review, and the review with the Phase 1 context pack. */
export const FLOWS = ['review', 'review-pack'] as const;

export interface EvalFinding {
  path: string;
  line: number;
  severity: string;
  title: string;
  /** False when the verifier rejected it (or it was otherwise dropped before posting). */
  verified: boolean;
}

export interface EvalCall {
  label: string;
  tokens: TokenUsage;
  turns?: number;
  reads: string[];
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
  /** What the context pack did (flow `review-pack` only). */
  context?: ReviewResult['context'];
}

export interface RunEvalOptions {
  entries: Entry[];
  flow: string;
  level: EvalLevel;
  /** `config.models` from qa.config.yaml; the level's profile picks the keys. */
  models: { parse: string; repair: string };
  fetchPr: FetchPr;
  ask: MeteredAsk;
  workDir: string;
  log: (line: string) => void;
  /** The context pack's code source for a checkout; injected for tests. */
  contextSource?: (options: GitSourceOptions) => ContextSource;
}

/** Reviews each entry in turn. A PR that cannot be fetched or reviewed is recorded, and the run goes on. */
export async function runEval(options: RunEvalOptions): Promise<EntryResult[]> {
  if (!(FLOWS as readonly string[]).includes(options.flow)) {
    throw new Error(`Unknown flow "${options.flow}". Known: ${FLOWS.join(', ')}.`);
  }
  const results: EntryResult[] = [];
  for (const [index, entry] of options.entries.entries()) {
    options.log(`[${index + 1}/${options.entries.length}] ${entry.id}`);
    const result = await runEntry(entry, options);
    if (result.error) options.log(`  ${result.status}: ${result.error}`);
    results.push(result);
  }
  return results;
}

async function runEntry(entry: Entry, options: RunEvalOptions): Promise<EntryResult> {
  const calls: EvalCall[] = [];
  const drafted: Finding[] = [];
  let fetched: { diff: string; dir: string };
  try {
    fetched = await options.fetchPr(entry, options.workDir);
  } catch (error) {
    const status = error instanceof PrUnavailableError ? 'unavailable' : 'failed';
    return { id: entry.id, status, error: message(error), findings: [], calls, ms: 0 };
  }

  // Records every call; the review parts' own findings are kept to see what the verifier dropped.
  const ask: Ask = async (request) => {
    const answer = await options.ask(request);
    calls.push({
      label: request.label ?? request.step ?? 'call',
      tokens: answer.tokens,
      ...(answer.turns !== undefined && { turns: answer.turns }),
      reads: answer.reads ?? [],
      ms: answer.durationMs,
    });
    // The verifier's calls are also step "review"; only the review parts carry findings.
    if (request.step === 'review' && request.label !== 'verify') {
      try {
        drafted.push(...parseReviewAnswer(answer.text).findings);
      } catch {
        // An invalid answer is retried by the review; nothing to keep from it.
      }
    }
    return answer.text;
  };

  const profile = LEVEL_PROFILES[options.level];
  const started = performance.now();
  try {
    const review = await reviewDiff({
      diff: fetched.diff,
      title: entry.title,
      description: entry.description,
      ask,
      model: options.models[profile.model],
      verifyModel: options.models[profile.verifyModel],
      repoDir: fetched.dir,
      maxCalls: profile.maxCalls,
      maxInline: profile.maxInline,
      strictness: profile.strictness,
      ...(options.flow === 'review-pack' && {
        context: {
          source: (options.contextSource ?? gitContextSource)({
            repoDir: fetched.dir,
            baseSha: entry.baseSha,
          }),
          maxTokens: profile.context.maxTokens,
          callersPerSymbol: profile.context.callersPerSymbol,
          testsPerSymbol: profile.context.testsPerSymbol,
        },
      }),
      log: (line) => options.log(`  ${line}`),
    });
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
  verified,
});

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
