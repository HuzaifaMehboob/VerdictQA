import { createHash } from 'node:crypto';
import { askValidated, type Ask } from '@qa/engine';
import { diffHash, parseDiff, type DiffFile } from './diff';
import {
  DEFAULT_MAX_INLINE,
  dropPosted,
  parseReviewAnswer,
  placeFindings,
  ReviewAnswerError,
  type Finding,
  type PostedFinding,
  type CriterionCoverage,
  type Strictness,
} from './findings';
import {
  chunkFiles,
  dropClassNameHunks,
  gateFiles,
  prioritizeFiles,
  type SkippedFile,
} from './gate';
import { READ_ONLY_TOOLS, REVIEW_SYSTEM, reviewPrompt, type CriterionRef } from './prompt';
import { verifyFindings } from './verify';

/** About 15k tokens of numbered diff per model call. */
export const DEFAULT_CHUNK_CHARS = 60_000;

export interface ReviewDiffOptions {
  /** The PR's unified diff, with secrets already masked. */
  diff: string;
  title: string;
  description?: string;
  ask: Ask;
  /** Writes the review (Sonnet by default). */
  model: string;
  /** Checks the findings (a cheaper model); no verifier when missing. */
  verifyModel?: string;
  /** The PR's head commit, checked out: the reviewer reads it with read-only tools. */
  repoDir: string;
  /** What earlier reviews of this PR did: skip unchanged files, never repeat a finding. */
  previous?: { fileHashes?: Record<string, string>; findings?: PostedFinding[] };
  /** Most model calls this review may make (the verifier counts as one). */
  maxCalls?: number;
  maxInline?: number;
  /** Which severities go inline (low: P0 · medium: P0, P1 · high: all). */
  strictness?: Strictness;
  /** The repo's own globs for files never to review. */
  ignorePaths?: string[];
  /** The team's .verdictqa/rules.md, read from the checkout. */
  rules?: string;
  /** The linked Jira ticket's criteria: the review says which ones the diff touches. */
  criteria?: { ticket: string; items: CriterionRef[] };
  /** Kinds the team turned off with 👎: dropped, and the model is told not to report them. */
  suppressedKinds?: string[];
  maxChunkChars?: number;
  log?: (line: string) => void;
}

export interface ReviewResult {
  /** The files reviewed now. */
  files: DiffFile[];
  /** Files skipped because an earlier review already covered the same changes. */
  unchanged: string[];
  skipped: SkippedFile[];
  summary: string;
  /** The lowest confidence any part gave; missing when no call was made. */
  confidence?: number;
  inline: Finding[];
  general: Finding[];
  /** How many findings the verifier rejected, and how many were already posted. */
  rejected: number;
  repeated: number;
  /** Findings dropped because the team turned their kind off. */
  suppressed: number;
  /** Per criterion: touched by any part of the diff; missing when no ticket was given. */
  criteria?: CriterionCoverage[];
  /** Hashes of the files reviewed now or unchanged, for the next review to compare. */
  fileHashes: Record<string, string>;
}

/**
 * Reviews a PR's diff, spending as little as possible:
 * files not worth a call and files unchanged since the last review are left
 * out, the rest is split into chunks within the call budget, each chunk is
 * reviewed (one retry on an invalid answer), a verifier drops findings it
 * cannot confirm, findings already posted are dropped, and what is left is
 * placed inline (P0/P1 on diff lines, up to the cap) or in the summary.
 * Makes no call when nothing changed.
 */
export async function reviewDiff({
  diff,
  title,
  description,
  ask,
  model,
  verifyModel,
  repoDir,
  previous = {},
  maxCalls = Number.POSITIVE_INFINITY,
  maxInline = DEFAULT_MAX_INLINE,
  strictness = 'medium',
  ignorePaths = [],
  rules,
  criteria,
  suppressedKinds = [],
  maxChunkChars = DEFAULT_CHUNK_CHARS,
  log = () => {},
}: ReviewDiffOptions): Promise<ReviewResult> {
  const gated = gateFiles(parseDiff(diff), ignorePaths);
  const salt = reviewSalt(rules, strictness);
  const hashes = new Map(gated.files.map((file) => [file.path, diffHash(file, salt)]));
  const unchanged = gated.files.filter((file) =>
    alreadyReviewed(file, previous.fileHashes?.[file.path], rules, strictness),
  );
  const changed = gated.files.filter((file) => !unchanged.includes(file));
  // Hashes stay on the whole diff; only the prompt leaves out className-only hunks.
  const styled = dropClassNameHunks(changed);

  const { chunks: allChunks, skipped: tooLarge } = chunkFiles(
    prioritizeFiles(styled.files, title),
    maxChunkChars,
  );
  // Keep a call for the verifier only when the budget leaves one for the review too.
  const reviewCalls = Math.max(1, maxCalls - (verifyModel && maxCalls >= 2 ? 1 : 0));
  const chunks = allChunks.slice(0, reviewCalls);
  const overBudget = allChunks
    .slice(reviewCalls)
    .flat()
    .map((file) => ({ path: file.path, reason: "over this review's call budget" }));
  const skipped = [...gated.skipped, ...styled.skipped, ...tooLarge, ...overBudget];
  const reviewed = chunks.flat();
  log(
    `review: ${reviewed.length} file(s) in ${chunks.length} part(s), ${unchanged.length} unchanged, ${skipped.length} skipped`,
  );

  const summaries: string[] = [];
  const confidences: number[] = [];
  const found: Finding[] = [];
  const coverage = new Map<string, CriterionCoverage>();
  for (const [index, files] of chunks.entries()) {
    const label = chunks.length > 1 ? `review part ${index + 1}/${chunks.length}` : 'review';
    const answer = await askValidated({
      ask,
      request: {
        model,
        system: REVIEW_SYSTEM,
        prompt: reviewPrompt({
          title,
          description,
          files,
          part: index + 1,
          parts: chunks.length,
          rules,
          strictness,
          criteria,
          suppressedKinds,
        }),
        step: 'review',
        label,
        tools: READ_ONLY_TOOLS,
        cwd: repoDir,
      },
      validate: parseReviewAnswer,
      Invalid: ReviewAnswerError,
      expected: 'the corrected JSON object',
      giveUp: 'The review answer was not valid',
    });
    if (answer.summary) summaries.push(answer.summary);
    confidences.push(answer.confidence);
    found.push(...answer.findings);
    // A criterion counts as touched if any part of the diff touches it.
    for (const item of answer.criteria ?? []) {
      const seen = coverage.get(item.id);
      if (!seen || (!seen.touched && item.touched)) coverage.set(item.id, item);
    }
  }

  const verified =
    verifyModel && chunks.length < maxCalls
      ? await verifyFindings({
          ask,
          model: verifyModel,
          findings: found,
          files: reviewed,
          repoDir,
          rules,
          suppressedKinds,
        })
      : { confirmed: found, rejected: [] };
  const allowed = verified.confirmed.filter((finding) => !suppressedKinds.includes(finding.kind));
  const { fresh, repeated } = dropPosted(allowed, previous.findings ?? []);

  const covered = [...reviewed, ...unchanged];
  return {
    files: reviewed,
    unchanged: unchanged.map((file) => file.path),
    skipped,
    // One sentence per part reads as a list, not as several overlapping summaries.
    summary:
      summaries.length > 1 ? summaries.map((line) => `- ${line}`).join('\n') : (summaries[0] ?? ''),
    ...(confidences.length > 0 && { confidence: Math.min(...confidences) }),
    ...placeFindings(fresh, reviewed, maxInline, strictness),
    rejected: verified.rejected.length,
    repeated: repeated.length,
    suppressed: verified.confirmed.length - allowed.length,
    // Only when this review read the diff: with nothing new reviewed, there is nothing to say.
    ...(criteria?.items.length &&
      chunks.length > 0 && {
        criteria: criteria.items.map(
          (item) => coverage.get(item.id) ?? { id: item.id, touched: false, note: 'not reviewed' },
        ),
      }),
    fileHashes: Object.fromEntries(covered.map((file) => [file.path, hashes.get(file.path)!])),
  };
}

/**
 * What a review was judged by, folded into each file's hash: new rules or a
 * new strictness make every file count as changed. Empty for the defaults,
 * so hashes saved before week 15 stay valid.
 */
export function reviewSalt(rules: string | undefined, strictness: Strictness): string {
  const parts = [
    rules?.trim() ? createHash('sha256').update(rules.trim()).digest('hex').slice(0, 16) : '',
    strictness === 'medium' ? '' : strictness,
  ];
  return parts.filter(Boolean).join(':');
}

const STRICTNESS_ORDER: Strictness[] = ['low', 'medium', 'high'];

/**
 * Whether a file's diff was already reviewed, at this strictness or a higher
 * one. A one-off High review must not make the next, Medium push start over.
 */
export function alreadyReviewed(
  file: DiffFile,
  previousHash: string | undefined,
  rules: string | undefined,
  strictness: Strictness,
): boolean {
  if (previousHash === undefined) return false;
  return STRICTNESS_ORDER.slice(STRICTNESS_ORDER.indexOf(strictness)).some(
    (level) => diffHash(file, reviewSalt(rules, level)) === previousHash,
  );
}
