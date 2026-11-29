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
});

export const reviewAnswerSchema = z.object({
  summary: z.string().trim().max(1500),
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

export interface PlacedFindings {
  /** On a line of the diff: posted as inline comments. */
  inline: Finding[];
  /** On a file or line outside the diff: listed in the summary instead. */
  general: Finding[];
}

const rank = (finding: Finding) => SEVERITIES.indexOf(finding.severity);

/**
 * Splits findings by whether GitHub will accept an inline comment on them:
 * only new-side lines inside the diff's hunks. Most severe first.
 */
export function placeFindings(findings: Finding[], files: DiffFile[]): PlacedFindings {
  const byPath = new Map(files.map((file) => [file.path, file]));
  const sorted = [...findings].sort((a, b) => rank(a) - rank(b));
  const inline: Finding[] = [];
  const general: Finding[] = [];
  for (const finding of sorted) {
    const onDiff = byPath.get(finding.path)?.commentable.has(finding.line);
    (onDiff ? inline : general).push(finding);
  }
  return { inline, general };
}
