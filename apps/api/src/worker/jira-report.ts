import {
  addJiraComment,
  outcomeOf,
  type AdfNode,
  type CriterionResult,
  type JiraComment,
  type TestRun,
} from '@qa/engine';
import type { LoadedConfig } from '@qa/shared';

/**
 * The run summary posted on the Jira ticket (QA-16), in Atlassian Document
 * Format: "QA run on PR #12: 3/4 criteria passed", the criteria that did not
 * pass, and a link to the PR.
 */

export interface JiraSummaryInput {
  /** owner/name */
  repo: string;
  pr: number;
  sha: string;
  url: string;
  run: TestRun;
}

const text = (value: string, href?: string): AdfNode => ({
  type: 'text',
  text: value,
  ...(href && { marks: [{ type: 'link', attrs: { href } }] }),
});
const paragraph = (...content: AdfNode[]): AdfNode => ({ type: 'paragraph', content });

function failureLine(result: CriterionResult): string {
  const name = `${result.criterionId ?? ''} ${result.title}`.trim();
  const { triage } = result;
  if (outcomeOf(result) === 'real_bug') return `${name}: real bug. ${triage!.reason}`;
  if (triage?.verdict === 'broken_test')
    return `${name}: the test could not be repaired. ${triage.reason}`;
  if (triage?.verdict === 'unknown') return `${name}: could not triage. ${triage.reason}`;
  return `${name}: failed.`;
}

export function jiraRunSummary({ repo, pr, sha, url, run }: JiraSummaryInput): AdfNode {
  const prUrl = `https://github.com/${repo}/pull/${pr}`;
  const { passed, total } = run.counts;
  const failing = run.results.filter((r) => r.status === 'fail');

  const content: AdfNode[] = [
    paragraph(
      text('QA run on '),
      text(`PR #${pr}`, prUrl),
      text(`: ${passed}/${total} criteria passed.`),
    ),
  ];
  if (failing.length > 0) {
    content.push({
      type: 'bulletList',
      content: failing.map((r) => ({
        type: 'listItem',
        content: [paragraph(text(failureLine(r)))],
      })),
    });
  }
  content.push(paragraph(text(`Tested ${url} at ${sha.slice(0, 7)} (run ${run.runId}).`)));
  // ADF puts `version` on the document itself; the engine's AdfNode type has no field for it.
  return { type: 'doc', version: 1, content } as AdfNode;
}

/**
 * Posts the summary on the ticket. Jira problems (no token, no permission,
 * ticket missing) are logged and swallowed, so they never stop the PR comment.
 */
export async function postJiraSummary(
  ticket: string,
  input: JiraSummaryInput,
  {
    config,
    fetch,
    log,
  }: { config: LoadedConfig; fetch?: typeof globalThis.fetch; log: (line: string) => void },
): Promise<JiraComment | undefined> {
  if (!config.secrets.jiraApiToken) {
    log(`Jira: JIRA_API_TOKEN is not set, so no comment on ${ticket}`);
    return undefined;
  }
  try {
    const comment = await addJiraComment(ticket, jiraRunSummary(input), { config, fetch });
    log(`Jira: commented on ${ticket} ${comment.url}`);
    return comment;
  } catch (error) {
    log(
      `Jira: could not comment on ${ticket}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return undefined;
  }
}
