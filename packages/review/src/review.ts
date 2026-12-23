import { createHash } from 'node:crypto';
import type { ContextReport } from '@qa/context';
import { askValidated, retryWithoutTools, type Ask } from '@qa/engine';
import {
  citedCode,
  planContextParts,
  splitLargeFile,
  type ReviewContextOptions,
  type ReviewPart,
} from './context';
import { diffHash, parseDiff, type DiffFile } from './diff';
import {
  DEFAULT_MAX_INLINE,
  dropPosted,
  mergeDuplicates,
  parseReviewAnswer,
  placeFindings,
  ReviewAnswerError,
  turnedOff,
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
import {
  fallbackOverview,
  isTrivial,
  OVERVIEW_SYSTEM,
  OverviewAnswerError,
  overviewPrompt,
  parseOverview,
  withNotes,
  type StoredOverview,
} from './overview';
import { READ_ONLY_TOOLS, reviewPrompt, reviewSystem, type CriterionRef } from './prompt';
import {
  earlierFindings,
  openFindings,
  scoreConfidence,
  type OpenFinding,
  type StoredOpenFinding,
} from './score';
import { verifyFindings } from './verify';

/** Why a file was left out when a push came in during the review. */
export const NEWER_COMMIT = 'a newer commit was pushed during the review';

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
  /** What earlier reviews of this PR did: skip unchanged files, never repeat a finding, reuse file notes. */
  previous?: {
    fileHashes?: Record<string, string>;
    findings?: PostedFinding[];
    overview?: { files: Record<string, string>; open?: StoredOpenFinding[] };
  };
  /** Most model calls this review may make (the verifier counts as one). */
  maxCalls?: number;
  /** Most turns per reviewer or verifier call; past it the call is retried once without tools. */
  maxTurns?: number;
  maxInline?: number;
  /** Which severities go inline (low: P0 · medium: P0, P1 · high: all). */
  strictness?: Strictness;
  /** The repo's own globs for files never to review. */
  ignorePaths?: string[];
  /** The team's .verdictqa/rules.md, read from the PR's base commit. */
  rules?: string;
  /** The linked Jira ticket's criteria: the review says which ones the diff touches. */
  criteria?: { ticket: string; items: CriterionRef[] };
  /** Kinds the team turned off with 👎: dropped, and the model is told not to report them. */
  suppressedKinds?: string[];
  /** The context pack: related files share a call, with their callers, types and tests. Off when missing. */
  context?: ReviewContextOptions;
  maxChunkChars?: number;
  log?: (line: string) => void;
  /**
   * Told each step as it starts: `Reading the diff`, `Reviewing part i of n`,
   * `Verifying findings` and `Writing the summary` (only when they run).
   * Its errors are ignored.
   */
  onStep?: (step: string) => void | Promise<void>;
  /**
   * Asked before every part but the first: true when a newer commit makes the rest pointless.
   * Those parts are left for the next review; what was already found is still reported.
   */
  isStale?: () => Promise<boolean>;
}

export interface ReviewResult {
  /** The files reviewed now. */
  files: DiffFile[];
  /** Files skipped because an earlier review already covered the same changes. */
  unchanged: string[];
  skipped: SkippedFile[];
  summary: string;
  /** The lowest confidence any part gave, capped by open findings; missing when no call was made. */
  confidence?: number;
  confidenceReason?: string;
  /** Findings still open on the whole PR: this run's, plus earlier ones nothing showed to be fixed. */
  open: OpenFinding[];
  /** The whole PR's overview (the model's, or the fallback); missing when no call was made. */
  overview?: StoredOverview;
  inline: Finding[];
  general: Finding[];
  /** Earlier findings the verifier saw fixed in this run. */
  fixed: number;
  /** How many findings the verifier rejected, and how many were already posted. */
  rejected: number;
  repeated: number;
  /** Findings dropped because the team turned their kind off, and the kinds that are off. */
  suppressed: number;
  suppressedKinds: string[];
  /** Per criterion: touched by any part of the diff; missing when no ticket was given. */
  criteria?: CriterionCoverage[];
  /** Hashes of the files reviewed now or unchanged, for the next review to compare. */
  fileHashes: Record<string, string>;
  /** What the context pack did; missing when the review ran without it. */
  context?: ContextReport;
  /** A push came in while it ran, and parts were left for the next review. */
  stale: boolean;
}

/**
 * Reviews a PR's diff, spending as little as possible:
 * files not worth a call and files unchanged since the last review are left
 * out, the rest is split into chunks within the call budget, each chunk is
 * reviewed (one retry on an invalid answer), a verifier drops findings it
 * cannot confirm and says which earlier ones are fixed, findings already
 * posted are dropped, and what is left is placed inline (P0/P1 on diff lines,
 * up to the cap) or in the summary. A part that fails is tried once more;
 * failing again, its files are listed as not reviewed and the rest is posted.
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
  maxTurns,
  maxInline = DEFAULT_MAX_INLINE,
  strictness = 'medium',
  ignorePaths = [],
  rules,
  criteria,
  suppressedKinds = [],
  context,
  maxChunkChars = DEFAULT_CHUNK_CHARS,
  log = () => {},
  onStep = () => {},
  isStale = async () => false,
}: ReviewDiffOptions): Promise<ReviewResult> {
  const step = async (name: string) => {
    try {
      await onStep(name);
    } catch {
      // Progress is best effort: it never fails the review.
    }
  };
  await step('Reading the diff');
  const all = parseDiff(diff);
  const gated = gateFiles(all, ignorePaths);
  const salt = reviewSalt(rules, strictness);
  const hashes = new Map(gated.files.map((file) => [file.path, diffHash(file, salt)]));
  const unchanged = gated.files.filter((file) =>
    alreadyReviewed(file, previous.fileHashes?.[file.path], rules, strictness),
  );
  const changed = gated.files.filter((file) => !unchanged.includes(file));
  // Hashes stay on the whole diff; only the prompt leaves out className-only hunks.
  const styled = dropClassNameHunks(changed);

  const ordered = prioritizeFiles(styled.files, title);
  const planned = context
    ? await planWithContext(ordered, context, maxChunkChars, log)
    : planPlain(ordered, maxChunkChars);
  const allChunks = planned.parts;
  // Keep a call for the verifier only when the budget leaves one for the review too.
  const reviewCalls = Math.max(1, maxCalls - (verifyModel && maxCalls >= 2 ? 1 : 0));
  const chunks = allChunks.slice(0, reviewCalls);
  const overBudget = allChunks.slice(reviewCalls);
  log(
    `review: ${changed.length} file(s) to review in ${chunks.length} part(s), ${unchanged.length} unchanged, ${overBudget.length} part(s) over the call budget`,
  );

  const summaries: string[] = [];
  const parts: { confidence: number; reason?: string }[] = [];
  // Notes for unchanged files come from the last review; this run's parts overwrite the rest.
  const fileNotes: Record<string, string> = {};
  for (const file of unchanged) {
    const note = previous.overview?.files[file.path];
    if (note) fileNotes[file.path] = note;
  }
  const reported: Finding[][] = [];
  const coverage = new Map<string, CriterionCoverage>();
  // The same for every part, so the CLI's cached system prompt covers it after the first part.
  const system = reviewSystem({
    parts: chunks.length,
    rules,
    strictness,
    hasCriteria: Boolean(criteria?.items.length),
    suppressedKinds,
    withContext: Boolean(context),
    graphTools: Boolean(context?.mcpServers),
    repoMap: planned.repoMap,
    coChange: planned.coChange,
  });
  // Reviewer and verifier calls use tools: past the turn limit they are retried once without them.
  const toolAsk = maxTurns ? retryWithoutTools(ask, log) : ask;
  const reviewPart = async (index: number) => {
    const { files, context: packed } = chunks[index]!;
    const label = chunks.length > 1 ? `review part ${index + 1}/${chunks.length}` : 'review';
    await step(`Reviewing part ${index + 1} of ${chunks.length}`);
    const answer = await askValidated({
      ask: toolAsk,
      request: {
        model,
        system,
        prompt: reviewPrompt({
          title,
          description,
          files,
          part: index + 1,
          parts: chunks.length,
          criteria,
          context: packed,
        }),
        step: 'review',
        label,
        tools: READ_ONLY_TOOLS,
        cwd: repoDir,
        ...(maxTurns && { maxTurns }),
        ...(context?.mcpServers && { mcpServers: context.mcpServers }),
      },
      validate: parseReviewAnswer,
      Invalid: ReviewAnswerError,
      expected: 'the corrected JSON object',
      giveUp: 'The review answer was not valid',
    });
    if (answer.summary) summaries.push(answer.summary);
    parts.push({ confidence: answer.confidence, reason: answer.confidenceReason });
    const inPart = new Set(files.map((file) => file.path));
    for (const note of answer.files) {
      if (inPart.has(note.path)) fileNotes[note.path] = note.change;
    }
    reported.push(answer.findings);
    // A criterion counts as touched if any part of the diff touches it.
    for (const item of answer.criteria ?? []) {
      const seen = coverage.get(item.id);
      if (!seen || (!seen.touched && item.touched)) coverage.set(item.id, item);
    }
  };

  // One part's failure must not throw away what the others found and cost.
  let calls = 0;
  let lastError: unknown;
  let stale = false;
  const attempt = async (indexes: number[]): Promise<number[]> => {
    const failed: number[] = [];
    for (const index of indexes) {
      // Not knowing (GitHub did not answer) is no reason to stop.
      stale ||= calls > 0 && (await isStale().catch(() => false));
      if (stale || calls >= reviewCalls) {
        failed.push(index);
        continue;
      }
      calls++;
      try {
        await reviewPart(index);
      } catch (error) {
        lastError = error;
        failed.push(index);
        log(
          `review part ${index + 1}/${chunks.length} failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return failed;
  };
  let failed = await attempt([...chunks.keys()]);
  // Nothing worked: the whole review fails, and the queue retries it later.
  if (chunks.length > 0 && failed.length === chunks.length) throw lastError;
  if (failed.length > 0) failed = await attempt(failed);

  // Merged before the verifier, so it checks each problem once.
  const found = mergeDuplicates(reported);

  // A large file split into pieces is still one reviewed file, but only a file whose every
  // piece was read is remembered as reviewed: the next review comes back to the others.
  const missed = new Map<string, string>();
  for (const part of overBudget) {
    for (const file of part.files) missed.set(file.path, "over this review's call budget");
  }
  for (const index of failed) {
    for (const file of chunks[index]!.files) {
      missed.set(file.path, stale ? NEWER_COMMIT : 'its part of the review failed');
    }
  }
  for (const file of planned.skipped) missed.set(file.path, file.reason);
  const reviewedPaths = new Set(
    chunks.flatMap((part, index) =>
      failed.includes(index) ? [] : part.files.map((file) => file.path),
    ),
  );
  const reviewed = styled.files.filter((file) => reviewedPaths.has(file.path));
  const skipped = [
    ...gated.skipped,
    ...styled.skipped,
    ...[...missed].map(([path, reason]) => ({
      path,
      reason: reviewedPaths.has(path) ? `only partly reviewed: ${reason}` : reason,
    })),
  ];

  // The last review's open findings, on every file still in the PR. Files read again
  // this run may hold a fix, so the verifier looks; the others cannot have changed state.
  const deleted = new Set(all.filter((file) => file.status === 'deleted').map((file) => file.path));
  const earlier = earlierFindings({
    previous: previous.findings ?? [],
    stored: previous.overview?.open,
    paths: new Set(
      [...reviewedPaths, ...[...unchanged, ...skipped].map((file) => file.path)].filter(
        (path) => !deleted.has(path),
      ),
    ),
    suppressedKinds,
  });
  const recheck = earlier.filter((finding) => reviewedPaths.has(finding.path));

  const verifierRan =
    verifyModel !== undefined && calls < maxCalls && (found.length > 0 || recheck.length > 0);
  if (verifierRan) await step('Verifying findings');
  const verified = verifierRan
    ? await verifyFindings({
        ask: toolAsk,
        model: verifyModel,
        maxTurns,
        findings: found,
        earlier: recheck,
        files: reviewed,
        repoDir,
        ...(context && { cited: await citedCode(found, context.source) }),
        ...(context?.mcpServers && { mcpServers: context.mcpServers }),
        rules,
        suppressedKinds,
        log,
      })
    : { confirmed: found, rejected: [], fixed: new Set<number>() };
  const fixed = new Set(recheck.filter((_, index) => verified.fixed.has(index)));
  const allowed = verified.confirmed.filter((finding) => !turnedOff(finding, suppressedKinds));
  const { fresh, repeated } = dropPosted(allowed, previous.findings ?? []);
  const placed = placeFindings(fresh, reviewed, maxInline, strictness);
  const open = openFindings({
    fresh,
    inline: placed.inline,
    repeated,
    previous: previous.findings ?? [],
    earlier: earlier.filter((finding) => !fixed.has(finding)),
  });
  const score = scoreConfidence(parts, open);

  const covered = [...reviewed, ...unchanged];
  const overview =
    chunks.length === 0
      ? undefined
      : await overviewOf({
          ask,
          model: verifyModel ?? model,
          // The overview gets a call only when the review parts and the verifier left one.
          run: calls + (verifierRan ? 1 : 0) < maxCalls,
          title,
          description,
          files: covered,
          partSummaries: summaries,
          fileNotes,
          unchanged: unchanged.map((file) => file.path),
          open,
          allowDiagram: !isTrivial(gated.files),
          log,
          step,
        });
  return {
    files: reviewed,
    unchanged: unchanged.map((file) => file.path),
    skipped,
    // One sentence per part reads as a list, not as several overlapping summaries.
    summary:
      summaries.length > 1 ? summaries.map((line) => `- ${line}`).join('\n') : (summaries[0] ?? ''),
    ...(score && { confidence: score.confidence, confidenceReason: score.reason }),
    ...placed,
    open,
    ...(overview && { overview }),
    fixed: fixed.size,
    rejected: verified.rejected.length,
    repeated: repeated.length,
    suppressed: verified.confirmed.length - allowed.length,
    suppressedKinds,
    // Only when this review read the diff: with nothing new reviewed, there is nothing to say.
    ...(criteria?.items.length &&
      chunks.length > 0 && {
        criteria: criteria.items.map(
          (item) => coverage.get(item.id) ?? { id: item.id, touched: false, note: 'not reviewed' },
        ),
      }),
    fileHashes: Object.fromEntries(
      covered
        .filter((file) => !missed.has(file.path))
        .map((file) => [file.path, hashes.get(file.path)!]),
    ),
    ...(planned.report && { context: planned.report }),
    stale,
  };
}

interface Plan {
  parts: ReviewPart[];
  skipped: SkippedFile[];
  /** The repo map for the system prompt; empty without one. */
  repoMap?: string;
  /** Co-change hints for the system prompt; empty without history. */
  coChange?: string;
  report?: ContextReport;
}

/**
 * Without the context pack: files in order, cut into chunks, a large one in pieces.
 * Only a file with a single line over the limit is skipped.
 */
function planPlain(files: DiffFile[], maxChunkChars: number): Plan {
  const pieces = files.flatMap((file) => splitLargeFile(file, maxChunkChars));
  const { chunks, skipped } = chunkFiles(pieces, maxChunkChars);
  return { parts: chunks.map((chunk) => ({ files: chunk, context: '' })), skipped };
}

/** With the context pack; if it fails, the plain plan, so the review still runs. */
async function planWithContext(
  files: DiffFile[],
  context: ReviewContextOptions,
  maxChunkChars: number,
  log: (line: string) => void,
): Promise<Plan> {
  try {
    const { parts, repoMap, coChange, report } = await planContextParts(
      files,
      context,
      maxChunkChars,
    );
    log(
      `context: ${report.changedSymbols} changed symbol(s), ${report.itemsKept} item(s) packed, ${report.itemsDropped} dropped, ${report.ms}ms`,
    );
    for (const warning of report.warnings) log(`context warning: ${warning}`);
    return { parts, skipped: [], repoMap, coChange, report };
  } catch (error) {
    log(
      `context pack failed, reviewing without it: ${error instanceof Error ? error.message : String(error)}`,
    );
    return planPlain(files, maxChunkChars);
  }
}

/**
 * The PR overview from one call without tools (one retry), or the fallback
 * built from the parts' summaries and file notes when the call is not run or
 * fails. A failed overview never fails the review.
 */
async function overviewOf(input: {
  ask: Ask;
  model: string;
  run: boolean;
  title: string;
  description?: string;
  files: DiffFile[];
  partSummaries: string[];
  fileNotes: Record<string, string>;
  /** Unchanged paths: one with no stored note is shown as unchanged, never stored as a note. */
  unchanged: string[];
  open: OpenFinding[];
  allowDiagram: boolean;
  log: (line: string) => void;
  step: (name: string) => Promise<void>;
}): Promise<StoredOverview> {
  const { files, partSummaries, fileNotes } = input;
  // Stored for the next review, which carries the ones on files unchanged by then.
  const open: StoredOpenFinding[] = input.open.map((finding) => ({
    path: finding.path,
    line: finding.line,
    severity: finding.severity,
    kind: finding.kind,
    title: finding.title,
    body: finding.body,
    inline: finding.inline,
  }));
  const rowNotes = { ...fileNotes };
  for (const path of input.unchanged) rowNotes[path] ??= 'unchanged since the last review';
  if (input.run) {
    await input.step('Writing the summary');
    try {
      const answer = await askValidated({
        ask: input.ask,
        request: {
          model: input.model,
          system: OVERVIEW_SYSTEM,
          prompt: overviewPrompt({
            title: input.title,
            description: input.description,
            files,
            partSummaries,
            fileNotes: rowNotes,
            findings: input.open,
            diffFiles: files,
            allowDiagram: input.allowDiagram,
          }),
          step: 'overview',
          label: 'overview',
        },
        validate: (text) =>
          parseOverview(
            text,
            files.map((file) => file.path),
          ),
        Invalid: OverviewAnswerError,
        expected: 'the corrected JSON object',
        giveUp: 'The overview answer was not valid',
      });
      if (answer.diagramDropped) input.log('overview diagram dropped');
      const diagram = input.allowDiagram ? answer.diagram : null;
      return { ...withNotes({ ...answer, diagram }, rowNotes, files), files: fileNotes, open };
    } catch (error) {
      input.log(`overview skipped: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return {
    ...fallbackOverview({ partSummaries, fileNotes: rowNotes, files }),
    files: fileNotes,
    open,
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
