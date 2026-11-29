import type { Finding } from './findings';
import type { SkippedFile } from './gate';

/** Marks VerdictQA's review body, so later weeks can find and update their own review. */
export const REVIEW_MARKER = '<!-- verdictqa:review -->';

/**
 * Model text is posted under the App's name, so it must not ping anyone:
 * `@name` gets a zero-width space after the `@`, and our own marker can't be
 * forged inside a finding.
 */
export function neutralize(text: string): string {
  return text.replace(/@(?=[A-Za-z0-9-])/g, '@​').replaceAll(REVIEW_MARKER, '');
}

export function inlineCommentBody(finding: Finding): string {
  return `**${finding.severity} · ${neutralize(finding.title)}**\n\n${neutralize(finding.body)}`;
}

export interface ReviewBodyInput {
  summary: string;
  inline: Finding[];
  general: Finding[];
  skipped: SkippedFile[];
  reviewedFiles: number;
  sha: string;
}

export function reviewBody({
  summary,
  inline,
  general,
  skipped,
  reviewedFiles,
  sha,
}: ReviewBodyInput): string {
  const all = [...inline, ...general];
  const counts = (['P0', 'P1', 'P2'] as const)
    .map((severity) => [severity, all.filter((f) => f.severity === severity).length] as const)
    .filter(([, count]) => count > 0)
    .map(([severity, count]) => `${count} ${severity}`)
    .join(' · ');
  const files = `${reviewedFiles} file${reviewedFiles === 1 ? '' : 's'}`;
  const tally =
    all.length === 0
      ? `No problems found in ${files}.`
      : `**${all.length} finding${all.length === 1 ? '' : 's'}** in ${files} · ${counts}` +
        (general.length > 0 ? ` · ${inline.length} inline, ${general.length} below` : '');

  const lines = [REVIEW_MARKER, '### VerdictQA code review', ''];
  if (summary.trim()) lines.push(neutralize(summary.trim()), '');
  lines.push(tally);
  if (general.length > 0) {
    lines.push('', '**Not on a changed line**', '');
    for (const finding of general) {
      lines.push(
        `- **${finding.severity} · ${neutralize(finding.title)}** (\`${finding.path}:${finding.line}\`): ${neutralize(finding.body)}`,
      );
    }
  }
  if (skipped.length > 0) {
    lines.push(
      '',
      `<details><summary>Not reviewed: ${skipped.length} file${skipped.length === 1 ? '' : 's'}</summary>`,
      '',
      ...skipped.map((file) => `- \`${file.path}\`: ${file.reason}`),
      '',
      '</details>',
    );
  }
  lines.push('', `<sub>Commit ${sha.slice(0, 7)} · ask again with \`@verdictqa review\`</sub>`);
  return lines.join('\n');
}
