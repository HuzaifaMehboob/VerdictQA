import type { Level } from '@qa/shared/settings';
import type { CriterionCoverage, Finding } from './findings';
import type { SkippedFile } from './gate';
import type { StoredOverview } from './overview';
import type { OpenFinding } from './score';
import { actionsBlock, statusRegion, type ReviewStatus } from './status';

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
  return text
    .replace(/@(?=[A-Za-z0-9-])/g, '@​')
    .replaceAll(REVIEW_MARKER, '')
    .replace(/<!-- verdictqa:review-id \d+ -->/g, '')
    .replaceAll('<!-- verdictqa:status -->', '')
    .replaceAll('<!-- verdictqa:status-end -->', '');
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
export function levelLine({ level, source, requested, reasons, notes }: LevelInfo): string {
  const base = source.split('+')[0];
  const why = reasons.join('; ');
  let how: string;
  if (base === 'auto') {
    // The risk score only picks the level; shown, it reads like a grade.
    how = 'auto' + (why ? `: ${why}` : '');
  } else if (base === 'repo') {
    how = 'the repo maximum (auto level is off)';
  } else if (requested !== undefined && requested !== level) {
    how = `requested **${capitalise(requested)}** via ${base}`;
  } else {
    how = `requested via ${base}`;
  }
  return neutralize([`Level **${capitalise(level)}**`, how, ...notes].join(' · '));
}

/** Names the review in its body, so a retry can tell that it was already posted. */
export const reviewIdMarker = (id: number) => `<!-- verdictqa:review-id ${id} -->`;

export interface ReviewBodyInput {
  /** The review's id in VerdictQA (see {@link reviewIdMarker}). */
  id?: number;
  level?: LevelInfo;
  summary: string;
  inline: Finding[];
  general: Finding[];
  skipped: SkippedFile[];
  reviewedFiles: number;
  sha: string;
  /** 0 (do not merge) to 5 (safe to merge); missing when no model call was made. */
  confidence?: number;
  confidenceReason?: string;
  /** Files whose changes were already reviewed at an earlier commit. */
  unchangedFiles?: number;
  /** Findings the verifier could not confirm. */
  rejected?: number;
  /** Findings an earlier review of this PR already posted. */
  repeated?: number;
  /** Findings dropped because the team turned their kind off. */
  suppressed?: number;
  /** Kinds the team turned off for the repo, named so it is never a silent filter. */
  suppressedKinds?: string[];
  /** The PR edits the review rules file; the base branch's rules were used. */
  rulesChanged?: boolean;
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

export function reviewBody({
  id,
  level,
  summary,
  inline,
  general,
  skipped,
  reviewedFiles,
  sha,
  confidence,
  confidenceReason,
  unchangedFiles = 0,
  rejected = 0,
  repeated = 0,
  suppressed = 0,
  suppressedKinds = [],
  rulesChanged = false,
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

  const marker = id === undefined ? REVIEW_MARKER : `${REVIEW_MARKER}\n${reviewIdMarker(id)}`;
  const lines = [marker, '### VerdictQA code review', ''];
  if (level) lines.push(levelLine(level), '');
  if (summary.trim()) lines.push(neutralize(summary.trim()), '');
  lines.push(confidence === undefined ? tally : `${tally} · merge confidence **${confidence}/5**`);
  if (confidenceReason?.trim())
    lines.push('', `Confidence reason: ${neutralize(confidenceReason.trim())}`);

  const notes = [
    rulesChanged && 'This PR changes the review rules; the rules from the base branch were used.',
    rejected > 0 && `${plural(rejected, 'finding')} dropped by the verifier`,
    repeated > 0 && `${repeated} already reported`,
    suppressedKinds.length > 0
      ? `turned off by team feedback: ${suppressedKinds.map((kind) => `\`${kind}\``).join(', ')}` +
        (suppressed > 0 ? ` (${suppressed} left out)` : '')
      : suppressed > 0 && `${suppressed} turned off by team feedback`,
    unchangedFiles > 0 && `${plural(unchangedFiles, 'file')} unchanged since the last review`,
  ].filter(Boolean);
  if (notes.length > 0) lines.push('', `<sub>${notes.join(' · ')}</sub>`);

  if (general.length > 0) {
    lines.push('', '**Not posted inline**', '');
    for (const finding of general.slice(0, MAX_LISTED)) {
      lines.push(
        `- **${finding.severity} · ${neutralize(finding.title)}** (\`${finding.path}:${finding.line}\`${finding.unverified ? ', not verified' : ''}): ${neutralize(finding.body)}`,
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

/** Rows of the Changes table before the rest are counted. */
const MAX_CHANGE_ROWS = 30;

export interface ReviewSectionInput {
  level?: LevelInfo;
  open: OpenFinding[];
  confidence?: number;
  confidenceReason?: string;
  overview?: StoredOverview;
  criteria?: CriterionCoverage[];
  skipped: SkippedFile[];
  reviewedFiles: number;
  /** The PR's URL: inline comment links hang off it. */
  prUrl: string;
  reviewUrl: string;
  sha: string;
  /** Where the review is; defaults to reviewed at `sha`. */
  status?: ReviewStatus;
}

function findingLine(finding: OpenFinding, prUrl: string): string {
  const where = `\`${finding.path}:${finding.line}\``;
  let label = where;
  if (finding.inline && finding.commentId !== undefined) {
    label = `[${where}](${prUrl}#discussion_r${finding.commentId})`;
  } else if (!finding.inline) {
    label = `${where} (not inline)`;
  }
  return `- ${finding.severity} · ${neutralize(finding.title)} · ${label}${finding.unverified ? ' · not verified' : ''}${finding.earlier ? ' · earlier commit' : ''}`;
}

const cell = (text: string) =>
  neutralize(text)
    .replace(/\|/g, '\\|')
    .replace(/\s*\n\s*/g, ' ');

/**
 * The code review part of VerdictQA's one PR comment: summary, confidence,
 * the open findings with links to their inline comments, what changed, an
 * optional diagram, acceptance criteria and the files not reviewed. The QA
 * part sits above it.
 */
export function reviewSection({
  level,
  open,
  confidence,
  confidenceReason,
  overview,
  criteria,
  skipped,
  reviewedFiles,
  prUrl,
  reviewUrl,
  sha,
  status = { state: 'reviewed', sha },
}: ReviewSectionInput): string {
  const lines = [statusRegion(status), '', '### Code review', ''];
  if (level) lines.push(levelLine(level), '');
  if (overview?.summary.trim()) lines.push(neutralize(overview.summary.trim()), '');
  if (confidence !== undefined) {
    const reason = confidenceReason?.trim();
    lines.push(`**Confidence ${confidence}/5**${reason ? ` — ${neutralize(reason)}` : ''}`, '');
  }
  if (open.length === 0) {
    lines.push(`No problems found. Checked ${plural(reviewedFiles, 'file')}.`, '');
  } else {
    lines.push(`**Findings** (${open.length})`, '');
    for (const finding of open.slice(0, MAX_LISTED)) lines.push(findingLine(finding, prUrl));
    if (open.length > MAX_LISTED) lines.push(`- …and ${open.length - MAX_LISTED} more`);
    lines.push('');
  }
  if (overview && overview.changes.length > 0) {
    lines.push('**Changes**', '', '| Files | What changed |', '| --- | --- |');
    for (const row of overview.changes.slice(0, MAX_CHANGE_ROWS)) {
      lines.push(
        `| ${row.files.map((file) => `\`${file}\``).join(', ')} | ${cell(row.description)} |`,
      );
    }
    if (overview.changes.length > MAX_CHANGE_ROWS) {
      lines.push('', `…and ${overview.changes.length - MAX_CHANGE_ROWS} more files`);
    }
    lines.push('');
  }
  if (overview?.diagram) {
    lines.push(
      `<details><summary>Diagram: ${neutralize(overview.diagram.title)}</summary>`,
      '',
      '```mermaid',
      overview.diagram.source,
      '```',
      '',
      '</details>',
      '',
    );
  }
  if (criteria && criteria.length > 0) {
    lines.push(
      '**Acceptance criteria in this diff**',
      '',
      ...criteria.map(
        (item) =>
          `- ${item.touched ? '✓' : '✗'} ${neutralize(item.id)}${item.note ? `: ${neutralize(item.note)}` : ''}`,
      ),
      '',
    );
  }
  if (skipped.length > 0) {
    lines.push(
      `<details><summary>Not reviewed: ${plural(skipped.length, 'file')}</summary>`,
      '',
      ...skipped.map((file) => `- \`${file.path}\`: ${file.reason}`),
      '',
      '</details>',
      '',
    );
  }
  lines.push(`[see the review](${reviewUrl}) · <sub>Reviewed commit ${sha.slice(0, 7)}</sub>`);
  lines.push('', actionsBlock());
  return lines.join('\n');
}
