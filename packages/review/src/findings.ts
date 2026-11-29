import { extractJson, schemaProblems } from '@qa/engine';
import { z } from 'zod';
import type { DiffFile } from './diff';

/**
 * What the model must answer, checked before anything is posted. Only these
 * fields reach GitHub, so text in the PR that tries to steer the model can at
 * most change what a finding says, never what gets posted where.
 */

export const SEVERITIES = ['P0', 'P1', 'P2'] as const;
export type Severity = (typeof SEVERITIES)[number];

const findingSchema = z.object({
  path: z.string().min(1),
  line: z.number().int().positive(),
  severity: z.enum(SEVERITIES),
  title: z.string().trim().min(1).max(120),
  body: z.string().trim().min(1).max(2000),
  /** The whole commented line, fixed: posted as a one-click GitHub suggestion. */
  suggestion: z.string().max(2000).optional(),
});

export const reviewAnswerSchema = z.object({
  summary: z.string().trim().max(1500),
  /** 0 = do not merge, 5 = safe to merge. */
  confidence: z.number().int().min(0).max(5),
  findings: z.array(findingSchema).max(50),
});

export type Finding = z.infer<typeof findingSchema>;
export type ReviewAnswer = z.infer<typeof reviewAnswerSchema>;

export class ReviewAnswerError extends Error {
  override name = 'ReviewAnswerError';
}

export function parseReviewAnswer(answer: string): ReviewAnswer {
  const parsed = reviewAnswerSchema.safeParse(extractJson(answer, '{', ReviewAnswerError));
  if (!parsed.success) throw new ReviewAnswerError(schemaProblems(parsed.error));
  return parsed.data;
}

/** At most this many inline comments per review; the rest go in the summary. */
export const DEFAULT_MAX_INLINE = 10;
/** Only these severities become inline comments; P2 is listed in the summary. */
const INLINE_SEVERITIES: Severity[] = ['P0', 'P1'];

export interface PlacedFindings {
  /** P0 and P1 on a line of the diff, most severe first, up to the cap: inline comments. */
  inline: Finding[];
  /** Everything else (P2, outside the diff, over the cap): listed in the summary. */
  general: Finding[];
}

const rank = (finding: Finding) => SEVERITIES.indexOf(finding.severity);

/**
 * Decides where each finding is posted. GitHub accepts an inline comment only
 * on a new-side line inside the diff's hunks, and a review with ten comments
 * is already a lot to read, so P2 and anything over the cap goes in the summary.
 */
export function placeFindings(
  findings: Finding[],
  files: DiffFile[],
  maxInline = DEFAULT_MAX_INLINE,
): PlacedFindings {
  const byPath = new Map(files.map((file) => [file.path, file]));
  const sorted = [...findings].sort((a, b) => rank(a) - rank(b));
  const inline: Finding[] = [];
  const general: Finding[] = [];
  for (const finding of sorted) {
    const fits =
      inline.length < maxInline &&
      INLINE_SEVERITIES.includes(finding.severity) &&
      byPath.get(finding.path)?.commentable.has(finding.line);
    (fits ? inline : general).push(finding);
  }
  return { inline, general };
}

/** A finding an earlier review of the PR already posted. */
export interface PostedFinding {
  path: string;
  line: number;
  title: string;
}

const sameTitle = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Drops findings already posted on the PR: same file and the same line or the
 * same title. A re-review must not repeat itself.
 */
export function dropPosted(
  findings: Finding[],
  posted: PostedFinding[],
): { fresh: Finding[]; repeated: Finding[] } {
  const fresh: Finding[] = [];
  const repeated: Finding[] = [];
  for (const finding of findings) {
    const seen = posted.some(
      (old) =>
        old.path === finding.path &&
        (old.line === finding.line || sameTitle(old.title, finding.title)),
    );
    (seen ? repeated : fresh).push(finding);
  }
  return { fresh, repeated };
}
