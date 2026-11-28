import type { Ticket } from './jira';
import type { Criterion } from './parse';
import type { CriterionResult } from './results';
import type { PreparedSpec, TestRun } from './run';

/** Terminal output for the CLI commands. */

export function formatTicket(ticket: Ticket): string {
  const meta = [ticket.type, ticket.status].filter(Boolean).join(' · ');
  const lines = [`${ticket.key}: ${ticket.title}`];
  if (meta) lines.push(meta);
  lines.push(ticket.url, '');

  if (ticket.acceptanceCriteria.length === 0) {
    lines.push(
      'No acceptance criteria found.',
      'Add an "Acceptance criteria" heading with a bullet list to the ticket description.',
    );
  } else {
    lines.push(`Acceptance criteria (${ticket.acceptanceCriteria.length}):`);
    ticket.acceptanceCriteria.forEach((criterion, index) => {
      lines.push(`  ${index + 1}. ${criterion}`);
    });
  }
  return lines.join('\n');
}

export function formatCriteria(
  ticket: Pick<Ticket, 'key' | 'title'>,
  criteria: Criterion[],
): string {
  const lines = [`${ticket.key}: ${ticket.title}`, ''];
  for (const criterion of criteria) {
    lines.push(`  ${criterion.id}${criterion.vague ? ' [vague]' : ''}  ${criterion.text}`);
    if (criterion.reason) lines.push(`        ${criterion.reason}`);
  }
  return lines.join('\n');
}

const MARK: Record<CriterionResult['status'], string> = { pass: '✓', fail: '✗', skip: '-' };

/** Indents a failure detail under its criterion; blank lines stay empty. */
const indentDetail = (line: string) => (line.trim() ? `         ${line}` : '');

/** ✓ / ✗ per criterion, grouped by ticket, with the error and screenshot of each failure. */
export function formatRun(run: TestRun, specs: PreparedSpec[] = []): string {
  const lines = [`Run ${run.runId} · ${run.baseUrl}`];
  const reused = specs.filter((spec) => spec.reused).length;
  if (specs.length > 0) {
    lines.push(`Specs: ${reused} reused, ${specs.length - reused} generated`);
  }

  const byTicket = new Map<string, CriterionResult[]>();
  for (const result of run.results) {
    const key = result.ticketKey ?? '(untagged)';
    byTicket.set(key, [...(byTicket.get(key) ?? []), result]);
  }

  for (const [key, results] of byTicket) {
    lines.push('', key);
    for (const result of results) {
      const id = (result.criterionId ?? '').padEnd(4);
      const time =
        result.status === 'skip' ? 'skipped' : `${(result.durationMs / 1000).toFixed(1)}s`;
      lines.push(`  ${MARK[result.status]} ${id} ${result.title} (${time})`);
      if (result.status !== 'fail') continue;
      if (result.error) lines.push(...result.error.split('\n').map(indentDetail));
      for (const shot of result.screenshots) lines.push(indentDetail(`screenshot: ${shot}`));
      if (result.trace)
        lines.push(indentDetail(`trace: npx playwright show-trace ${result.trace}`));
    }
  }

  for (const error of run.errors) lines.push('', `Error: ${error}`);

  const { total, passed, failed, skipped } = run.counts;
  lines.push(
    '',
    `${total} criteria · ${passed} passed · ${failed} failed · ${skipped} skipped`,
    `Results: ${run.resultsFile}`,
  );
  return lines.join('\n');
}
