import type { Ticket } from './jira';
import type { Criterion } from './parse';
import { outcomeOf, type CriterionResult, type Outcome } from './results';
import type { PreparedSpec, TestRun } from './run';
import type { SmokeRun } from './smoke';
import type { UsageReport } from './usage';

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

const MARK: Record<Outcome, string> = { pass: '✓', real_bug: '✗', attention: '⚠', vague: '⚠' };

/** Indents a failure detail under its criterion; blank lines stay empty. */
const indentDetail = (line: string) => (line.trim() ? `         ${line}` : '');

/** What follows the title: the time, or why the criterion needs a look. */
function verdictText(result: CriterionResult): string {
  const time = `${(result.durationMs / 1000).toFixed(1)}s`;
  const { triage } = result;
  switch (outcomeOf(result)) {
    case 'pass':
      return triage?.repaired ? `(${time}, test repaired: ${triage.reason})` : `(${time})`;
    case 'vague':
      return '— vague criterion, no test';
    case 'real_bug':
      return `— real bug: ${triage!.reason}`;
    case 'attention':
      if (triage?.verdict === 'broken_test')
        return `— test could not be repaired: ${triage.reason}`;
      if (triage?.verdict === 'unknown') return `— could not triage: ${triage.reason}`;
      return '— failed (not triaged)';
  }
}

/**
 * One line per criterion, grouped by ticket: ✓ pass, ✗ real bug, ⚠ vague or
 * unrepaired. Failures show the error, screenshot and trace. Then the totals
 * and the run's model usage.
 */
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
      lines.push(`  ${MARK[outcomeOf(result)]} ${id} ${result.title} ${verdictText(result)}`);
      if (result.status !== 'fail') continue;
      if (result.error) lines.push(...result.error.split('\n').map(indentDetail));
      for (const shot of result.screenshots) lines.push(indentDetail(`screenshot: ${shot}`));
      if (result.trace) {
        lines.push(indentDetail(`trace: npx playwright show-trace ${result.trace}`));
      }
    }
  }

  for (const error of run.errors) lines.push('', `Error: ${error}`);
  if (run.stoppedBy) lines.push('', `Stopped early: ${run.stoppedBy}`);

  const { total, passed, realBugs, attention, vague } = run.counts;
  lines.push(
    '',
    `${total} criteria · ${passed} passed · ${realBugs} real bug${realBugs === 1 ? '' : 's'} · ` +
      `${attention} need attention · ${vague} vague`,
  );
  if (run.usage) lines.push(formatUsage(run.usage));
  lines.push(`Results: ${run.resultsFile}`);
  return lines.join('\n');
}

export function formatUsage({ maxCalls, total, byStep }: UsageReport): string {
  const steps = Object.entries(byStep)
    .map(([step, totals]) => `${step} ${totals.calls}`)
    .join(', ');
  const tokens =
    total.tokens >= 1000 ? `${(total.tokens / 1000).toFixed(1)}k` : String(total.tokens);
  return (
    `Usage: ${total.calls} of ${maxCalls} model calls${steps ? ` (${steps})` : ''} · ` +
    `${tokens} tokens · ~$${total.costUsd.toFixed(2)} list price`
  );
}

/** One line per page: ✓ loaded cleanly, ✗ with what went wrong. */
export function formatSmoke(run: SmokeRun): string {
  const lines = [`Smoke run ${run.runId} · ${run.baseUrl} (read-only: pages are only opened)`, ''];
  for (const page of run.pages) {
    const time = `${(page.durationMs / 1000).toFixed(1)}s`;
    const status = page.status === undefined ? 'no response' : `HTTP ${page.status}`;
    lines.push(`  ${page.ok ? '✓' : '✗'} ${page.path}  ${status} (${time})`);
    for (const problem of page.problems) lines.push(indentDetail(problem));
    if (!page.ok && page.screenshot) lines.push(indentDetail(`screenshot: ${page.screenshot}`));
  }
  lines.push(
    '',
    `${run.pages.length} page${run.pages.length === 1 ? '' : 's'} · ${run.passed} passed · ${run.failed} failed`,
    `Results: ${run.resultsFile}`,
  );
  return lines.join('\n');
}
