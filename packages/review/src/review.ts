import { askValidated, type Ask } from '@qa/engine';
import { parseDiff, type DiffFile } from './diff';
import { parseReviewAnswer, placeFindings, ReviewAnswerError, type Finding } from './findings';
import { chunkFiles, gateFiles, type SkippedFile } from './gate';
import { READ_ONLY_TOOLS, REVIEW_SYSTEM, reviewPrompt } from './prompt';

/** About 15k tokens of numbered diff per model call. */
export const DEFAULT_CHUNK_CHARS = 60_000;

export interface ReviewDiffOptions {
  /** The PR's unified diff, with secrets already masked. */
  diff: string;
  title: string;
  description?: string;
  ask: Ask;
  model: string;
  /** The PR's head commit, checked out: the reviewer reads it with read-only tools. */
  repoDir: string;
  maxChunkChars?: number;
  log?: (line: string) => void;
}

export interface ReviewResult {
  /** The files that were reviewed (after the gate). */
  files: DiffFile[];
  skipped: SkippedFile[];
  summary: string;
  inline: Finding[];
  general: Finding[];
}

/**
 * Reviews a PR's diff: drop files not worth a model call, split the rest into
 * chunks, ask once per chunk (one retry on an invalid answer), then place each
 * finding inline or in the summary. Makes no call when nothing is left to review.
 */
export async function reviewDiff({
  diff,
  title,
  description,
  ask,
  model,
  repoDir,
  maxChunkChars = DEFAULT_CHUNK_CHARS,
  log = () => {},
}: ReviewDiffOptions): Promise<ReviewResult> {
  const gated = gateFiles(parseDiff(diff));
  const { chunks, skipped: tooLarge } = chunkFiles(gated.files, maxChunkChars);
  const skipped = [...gated.skipped, ...tooLarge];
  const reviewed = chunks.flat();
  log(`review: ${reviewed.length} file(s) in ${chunks.length} part(s), ${skipped.length} skipped`);

  const summaries: string[] = [];
  const findings: Finding[] = [];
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
    findings.push(...answer.findings);
  }

  return {
    files: reviewed,
    skipped,
    summary: summaries.join('\n\n'),
    ...placeFindings(findings, reviewed),
  };
}
