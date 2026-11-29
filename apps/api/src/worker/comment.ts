import { formatUsage, outcomeOf, type CriterionResult, type TestRun } from '@qa/engine';
import { COMMENT_MARKER } from '../github/github-app';

/**
 * The PR comment (QA-15): one table row per criterion with ✓ / ✗ / ⚠, the
 * triage reason for failures, and the run's usage. Every comment starts with
 * a hidden marker so the next run updates it instead of adding another.
 */

const MARK = { pass: '✓', real_bug: '✗', attention: '⚠', vague: '⚠' } as const;

/** Keeps a table cell on one line and stops `|` from breaking the table. */
const cell = (text: string) => text.replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim();

function resultText(result: CriterionResult): string {
  const { triage } = result;
  switch (outcomeOf(result)) {
    case 'pass':
      return triage?.repaired ? `passed (test repaired: ${triage.reason})` : 'passed';
    case 'vague':
      return 'vague criterion, no test';
    case 'real_bug':
      return `**real bug:** ${triage!.reason}`;
    case 'attention':
      if (triage?.verdict === 'broken_test') return `test could not be repaired: ${triage.reason}`;
      if (triage?.verdict === 'unknown') return `could not triage: ${triage.reason}`;
      return `failed: ${result.error?.split('\n')[0] ?? 'see the run'}`;
  }
}

function headline(run: TestRun): string {
  const { realBugs, attention, passed, total } = run.counts;
  if (run.errors.length > 0) return '⚠ the tests could not run';
  if (realBugs > 0) return `✗ ${realBugs} real bug${realBugs === 1 ? '' : 's'} found`;
  if (attention > 0) return `⚠ ${attention} need${attention === 1 ? 's' : ''} attention`;
  return `✓ all ${passed} of ${total} criteria passed`;
}

export interface RunCommentInput {
  ticket: string;
  sha: string;
  url: string;
  source: 'preview' | 'staging';
  run: TestRun;
  /** Turns a stored screenshot path into a link the reader can open (GET /artifacts/...). */
  screenshotUrl?: (screenshot: string) => string | undefined;
}

export function runComment({
  ticket,
  sha,
  url,
  source,
  run,
  screenshotUrl,
}: RunCommentInput): string {
  const lines = [
    COMMENT_MARKER,
    `### VerdictQA · ${ticket} · ${headline(run)}`,
    '',
    `Tested ${url} (${source === 'preview' ? 'Vercel preview' : 'staging'}) at \`${sha.slice(0, 7)}\` · run \`${run.runId}\``,
    '',
    '| | Criterion | Result |',
    '| --- | --- | --- |',
    ...run.results.map(
      (r) =>
        `| ${MARK[outcomeOf(r)]} | ${cell(`${r.criterionId ?? ''} ${r.title}`)} | ${cell(resultText(r))} |`,
    ),
  ];

  const shots = run.results
    .filter((r) => r.status === 'fail')
    .flatMap((r) =>
      r.screenshots.map((shot) => {
        const link = screenshotUrl?.(shot);
        const name = shot.split('/').at(-1) ?? shot;
        return `- ${r.criterionId ?? r.title}: ${link ? `[${name}](${link})` : `\`${shot}\``}`;
      }),
    );
  if (shots.length > 0) lines.push('', '**Failure screenshots**', '', ...shots);
  for (const error of run.errors) lines.push('', `> ⚠ ${cell(error)}`);
  if (run.stoppedBy) lines.push('', `> ⚠ Stopped early: ${cell(run.stoppedBy)}`);
  if (run.usage) lines.push('', `<sub>${formatUsage(run.usage)}</sub>`);
  return lines.join('\n');
}

/** A short comment for a PR the agent could not test, saying why. */
export function skipComment(reason: string): string {
  return [COMMENT_MARKER, '### VerdictQA · skipped', '', reason].join('\n');
}

export const NO_TICKET_REASON =
  'No Jira ticket found. Put the key in the branch name (e.g. `feature/PD-12-add-item`) or the PR title (e.g. `PD-12: Add item`), then label the PR `ready-for-qa` again.';

export function failureComment(
  ticket: string | undefined,
  error: string,
  attempts: number,
): string {
  return [
    COMMENT_MARKER,
    `### VerdictQA${ticket ? ` · ${ticket}` : ''} · run failed`,
    '',
    `The run crashed ${attempts} times and was given up: ${cell(error)}`,
  ].join('\n');
}
