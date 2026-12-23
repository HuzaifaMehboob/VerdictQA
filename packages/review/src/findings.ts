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

/**
 * Finding types, from a fixed list so team feedback can match them across
 * reviews: a kind the team keeps 👎-ing is turned off for the repo.
 */
export const KINDS = [
  'logic-error',
  'off-by-one',
  'null-dereference',
  'missing-await',
  'error-handling',
  'race-condition',
  'security-injection',
  'xss',
  'auth',
  'secrets',
  'data-loss',
  'resource-leak',
  'performance',
  'api-contract',
  'type-mismatch',
  'convention',
  'other',
] as const;
export type Kind = (typeof KINDS)[number];

const findingSchema = z.object({
  path: z.string().min(1),
  line: z.number().int().positive(),
  severity: z.enum(SEVERITIES),
  title: z.string().trim().min(1).max(120),
  body: z.string().trim().min(1).max(2000),
  /** The whole commented line, fixed: posted as a one-click GitHub suggestion. */
  suggestion: z.string().max(2000).optional(),
  /** Anything outside the list (or missing) counts as "other". */
  kind: z.enum(KINDS).catch('other'),
  /** Code the reviewer relied on (context pack): shown to the verifier. Dropped when malformed. */
  evidence: z
    .array(
      z.object({
        path: z.string().min(1),
        start: z.number().int().positive(),
        end: z.number().int().positive(),
      }),
    )
    .max(5)
    .optional()
    .catch(undefined),
});

const criterionCoverageSchema = z.object({
  id: z.string().min(1),
  touched: z.boolean(),
  note: z.string().trim().max(300).default(''),
});

const fileNoteSchema = z.object({
  path: z.string().trim().min(1),
  change: z
    .string()
    .trim()
    .min(1)
    .transform((text) => text.slice(0, 300)),
});

/** Bad notes are dropped one by one: a sloppy file note never fails the review. */
const fileNotesSchema = z.preprocess(
  (value) =>
    Array.isArray(value)
      ? value.flatMap((entry) => {
          const note = fileNoteSchema.safeParse(entry);
          return note.success ? [note.data] : [];
        })
      : [],
  z.array(fileNoteSchema),
);

export const reviewAnswerSchema = z.object({
  summary: z.string().trim().max(1500),
  /** 0 = do not merge, 5 = safe to merge. */
  confidence: z.number().int().min(0).max(5),
  /** Why the score is what it is; the concrete risk when it is below 5. */
  confidenceReason: z
    .string()
    .trim()
    .transform((text) => text.slice(0, 300))
    .optional()
    .catch(undefined),
  /** One note per changed file: what changed in it. */
  files: fileNotesSchema,
  findings: z.array(findingSchema).max(50),
  /** Whether the diff touches each Jira acceptance criterion; only asked when the PR has a ticket. */
  criteria: z.array(criterionCoverageSchema).optional(),
});

export type Finding = z.infer<typeof findingSchema> & {
  /** The verifier ran but gave no verdict on it: listed in the summary, never posted inline. */
  unverified?: boolean;
};

/** Whether team feedback hides this finding: its kind is turned off and it is not a P0. */
export const turnedOff = (
  finding: { severity?: string; kind?: string },
  kinds: readonly string[],
) => finding.severity !== 'P0' && kinds.includes(finding.kind ?? 'other');
export type CriterionCoverage = z.infer<typeof criterionCoverageSchema>;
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
export type Strictness = 'low' | 'medium' | 'high';
/** Which severities become inline comments; the others are listed in the summary. */
const INLINE_SEVERITIES: Record<Strictness, Severity[]> = {
  low: ['P0'],
  medium: ['P0', 'P1'],
  high: ['P0', 'P1', 'P2'],
};

export interface PlacedFindings {
  /** P0 and P1 on a line of the diff, most severe first, up to the cap: inline comments. */
  inline: Finding[];
  /** Everything else (P2, outside the diff, over the cap, unverified): listed in the summary. */
  general: Finding[];
}

const rank = (finding: Finding) => SEVERITIES.indexOf(finding.severity);

/**
 * Decides where each finding is posted. GitHub accepts an inline comment only
 * on a new-side line inside the diff's hunks, and a review with ten comments
 * is already a lot to read, so the severities below the repo's strictness and
 * anything over the cap go in the summary.
 */
export function placeFindings(
  findings: Finding[],
  files: DiffFile[],
  maxInline = DEFAULT_MAX_INLINE,
  strictness: Strictness = 'medium',
): PlacedFindings {
  const byPath = new Map(files.map((file) => [file.path, file]));
  const sorted = [...findings].sort((a, b) => rank(a) - rank(b));
  const inline: Finding[] = [];
  const general: Finding[] = [];
  for (const finding of sorted) {
    const fits =
      !finding.unverified &&
      inline.length < maxInline &&
      INLINE_SEVERITIES[strictness].includes(finding.severity) &&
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
  severity?: Severity;
  kind?: string;
  body?: string;
  inline?: boolean;
  commentId?: number;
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

/**
 * One finding per problem: two parts of a review (a file cut in pieces, a shared
 * cause) can both report it. On the same line with the same kind or title, the
 * most severe one stays. Findings of one part are never merged with each other:
 * the reviewer listed them side by side, so it means different problems.
 */
export function mergeDuplicates(parts: Finding[][]): Finding[] {
  const kept: Finding[] = [];
  for (const part of parts) {
    const earlier = kept.length;
    for (const finding of part) {
      const index = kept
        .slice(0, earlier)
        .findIndex(
          (other) =>
            other.path === finding.path &&
            other.line === finding.line &&
            (other.kind === finding.kind || sameTitle(other.title, finding.title)),
        );
      if (index === -1) kept.push(finding);
      else if (rank(finding) < rank(kept[index]!)) kept[index] = finding;
    }
  }
  return kept;
}
