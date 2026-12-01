import type { Level } from '@qa/shared/settings';
import type { CriterionCoverage, Finding } from './findings';
import type { SkippedFile } from './gate';

/** Marks VerdictQA's review body, so later weeks can find and update their own review. */
export const REVIEW_MARKER = '<!-- verdictqa:review -->';

/** The summary lists at most this many findings; the rest are counted. */
const MAX_LISTED = 20;

/**
 * Model text is posted under the App's name, so it must not ping anyone:
 * `@name` gets a zero-width space after the `@`, and our own marker can't be
 * forged inside a finding.
 */
export function neutralize(text: string): string {
  return text.replace(/@(?=[A-Za-z0-9-])/g, '@​').replaceAll(REVIEW_MARKER, '');
}

/**
 * The inline comment, with the fix as a GitHub suggestion when the model gave
 * one. Code in a fence is not scanned for mentions, so the suggestion is left
 * as written; one that could close the fence early is dropped.
 */
export function inlineCommentBody(finding: Finding): string {
  const text = `**${finding.severity} · ${neutralize(finding.title)}**\n\n${neutralize(finding.body)}`;
  const suggestion = finding.suggestion;
  if (suggestion === undefined || suggestion.includes('```')) return text;
  return `${text}\n\n\`\`\`suggestion\n${suggestion.replace(/\n+$/, '')}\n\`\`\``;
}

/** What the review shows about its level: which one ran and why. */
export interface LevelInfo {
  level: Level;
  /** 'auto' | 'label' | 'description' | 'comment' | 'repo', then '+floor' and/or '+capped'. */
  source: string;
  /** The PR's own request, when one was applied (even if capped). */
  requested?: Level;
  score?: number;
  reasons: string[];
  notes: string[];
}

const capitalise = (level: Level) => level[0]!.toUpperCase() + level.slice(1);

/** One line saying the level and why, so a reader knows how hard the PR was looked at. */
export function levelLine({ level, source, requested, score, reasons, notes }: LevelInfo): string {
  const base = source.split('+')[0];
  const why = reasons.join('; ');
  let how: string;
  if (base === 'auto') {
    how = (score === undefined ? 'auto' : `auto, score ${score}`) + (why ? `: ${why}` : '');
  } else if (base === 'repo') {
    how = 'the repo maximum (auto level is off)';
  } else if (requested !== undefined && requested !== level) {
    how = `requested **${capitalise(requested)}** via ${base}`;
  } else {
    how = `requested via ${base}`;
  }
  return neutralize([`Level **${capitalise(level)}**`, how, ...notes].join(' · '));
}

export interface ReviewBodyInput {
  level?: LevelInfo;
  summary: string;
  inline: Finding[];
  general: Finding[];
  skipped: SkippedFile[];
  reviewedFiles: number;
  sha: string;
  /** 0 (do not merge) to 5 (safe to merge); missing when no model call was made. */
  confidence?: number;
  /** Files whose changes were already reviewed at an earlier commit. */
  unchangedFiles?: number;
  /** Findings the verifier could not confirm. */
  rejected?: number;
  /** Findings an earlier review of this PR already posted. */
  repeated?: number;
  /** Findings dropped because the team turned their kind off. */
  suppressed?: number;
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

export function reviewBody({
  level,
  summary,
  inline,
  general,
  skipped,
  reviewedFiles,
  sha,
  confidence,
  unchangedFiles = 0,
  rejected = 0,
  repeated = 0,
  suppressed = 0,
}: ReviewBodyInput): string {
  const all = [...inline, ...general];
  const counts = (['P0', 'P1', 'P2'] as const)
    .map((severity) => [severity, all.filter((f) => f.severity === severity).length] as const)
    .filter(([, count]) => count > 0)
    .map(([severity, count]) => `${count} ${severity}`)
    .join(' · ');
  const files = plural(reviewedFiles, 'file');
  const tally =
    all.length === 0
      ? `No new problems found in ${files}.`
      : `**${plural(all.length, 'finding')}** in ${files} · ${counts}` +
        (general.length > 0 ? ` · ${inline.length} inline, ${general.length} below` : '');

  const lines = [REVIEW_MARKER, '### VerdictQA code review', ''];
  if (level) lines.push(levelLine(level), '');
  if (summary.trim()) lines.push(neutralize(summary.trim()), '');
  lines.push(confidence === undefined ? tally : `${tally} · merge confidence **${confidence}/5**`);

  const notes = [
    rejected > 0 && `${plural(rejected, 'finding')} dropped by the verifier`,
    repeated > 0 && `${repeated} already reported`,
    suppressed > 0 && `${suppressed} turned off by team feedback`,
    unchangedFiles > 0 && `${plural(unchangedFiles, 'file')} unchanged since the last review`,
  ].filter(Boolean);
  if (notes.length > 0) lines.push('', `<sub>${notes.join(' · ')}</sub>`);

  if (general.length > 0) {
    lines.push('', '**Not posted inline**', '');
    for (const finding of general.slice(0, MAX_LISTED)) {
      lines.push(
        `- **${finding.severity} · ${neutralize(finding.title)}** (\`${finding.path}:${finding.line}\`): ${neutralize(finding.body)}`,
      );
    }
    if (general.length > MAX_LISTED) lines.push(`- …and ${general.length - MAX_LISTED} more`);
  }
  if (skipped.length > 0) {
    lines.push(
      '',
      `<details><summary>Not reviewed: ${plural(skipped.length, 'file')}</summary>`,
      '',
      ...skipped.map((file) => `- \`${file.path}\`: ${file.reason}`),
      '',
      '</details>',
    );
  }
  lines.push('', `<sub>Commit ${sha.slice(0, 7)} · ask again with \`@verdictqa review\`</sub>`);
  return lines.join('\n');
}

export interface ReviewSectionInput {
  level?: LevelInfo;
  inline: Finding[];
  general: Finding[];
  confidence?: number;
  criteria?: CriterionCoverage[];
  reviewUrl: string;
  sha: string;
}

/**
 * The code review part of VerdictQA's one PR comment (week 16): counts,
 * confidence, which acceptance criteria the diff touches, and a link to the
 * review with the inline comments. The QA part sits above it.
 */
export function reviewSection({
  level,
  inline,
  general,
  confidence,
  criteria,
  reviewUrl,
  sha,
}: ReviewSectionInput): string {
  const all = [...inline, ...general];
  const counts = (['P0', 'P1', 'P2'] as const)
    .map((severity) => [severity, all.filter((f) => f.severity === severity).length] as const)
    .filter(([, count]) => count > 0)
    .map(([severity, count]) => `${count} ${severity}`)
    .join(' · ');
  const tally =
    all.length === 0 ? 'No new problems found' : `${plural(all.length, 'finding')} · ${counts}`;
  const lines = [
    '### Code review',
    '',
    ...(level ? [levelLine(level), ''] : []),
    `${tally}${confidence === undefined ? '' : ` · merge confidence **${confidence}/5**`} · [see the review](${reviewUrl})`,
  ];
  if (criteria && criteria.length > 0) {
    lines.push(
      '',
      '**Acceptance criteria in this diff**',
      '',
      ...criteria.map(
        (item) =>
          `- ${item.touched ? '✓' : '✗'} ${neutralize(item.id)}${item.note ? `: ${neutralize(item.note)}` : ''}`,
      ),
    );
  }
  lines.push('', `<sub>Reviewed commit ${sha.slice(0, 7)}</sub>`);
  return lines.join('\n');
}
