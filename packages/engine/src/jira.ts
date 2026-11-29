import type { LoadedConfig } from '@qa/shared';
import { adfToText, type AdfNode } from './adf';
import { extractAcceptanceCriteria } from './criteria';

export interface Ticket {
  key: string;
  title: string;
  status?: string;
  type?: string;
  /** Link to the ticket in the Jira UI. */
  url: string;
  /** Description rendered from ADF to plain text. */
  description: string;
  acceptanceCriteria: string[];
}

/** The parts of a Jira `GET /rest/api/3/issue/{key}` response we use. */
export interface JiraIssueResponse {
  key: string;
  fields: {
    summary?: string;
    description?: AdfNode | string | null;
    status?: { name?: string };
    issuetype?: { name?: string };
  };
}

export class JiraError extends Error {
  override name = 'JiraError';
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

export interface GetTicketOptions {
  config: Pick<LoadedConfig, 'jira' | 'secrets'>;
  /** Injected for tests. Defaults to the global `fetch`. */
  fetch?: typeof fetch;
  /** Request timeout in milliseconds. */
  timeoutMs?: number;
}

const ISSUE_KEY = /^[A-Z][A-Z0-9_]*-[1-9]\d*$/;
const FIELDS = ['summary', 'description', 'status', 'issuetype'];

export function normalizeIssueKey(key: string): string {
  const normalized = key.trim().toUpperCase();
  if (!ISSUE_KEY.test(normalized)) {
    throw new JiraError(`"${key}" is not a Jira issue key. Expected something like PD-1.`);
  }
  return normalized;
}

const ISSUE_KEY_IN_TEXT = /\b[A-Z][A-Z0-9]+-\d+\b/;

/**
 * Finds a Jira key such as PD-12 in the first text that has one, e.g. a
 * branch name ("feature/PD-12-add-item") and then a PR title ("PD-12: Add item").
 */
export function findIssueKey(...texts: (string | undefined)[]): string | undefined {
  for (const text of texts) {
    const match = text && ISSUE_KEY_IN_TEXT.exec(text);
    if (match) return match[0];
  }
  return undefined;
}

/** Fetches one Jira issue and returns its title and acceptance criteria. */
export async function getTicket(key: string, options: GetTicketOptions): Promise<Ticket> {
  const issueKey = normalizeIssueKey(key);
  const response = await jiraRequest(
    `/rest/api/3/issue/${encodeURIComponent(issueKey)}?fields=${encodeURIComponent(FIELDS.join(','))}`,
    { key: issueKey, action: 'view' },
    options,
  );
  return toTicket((await response.json()) as JiraIssueResponse, options.config.jira.baseUrl);
}

export interface JiraComment {
  id: string;
  /** Opens the ticket scrolled to the comment. */
  url: string;
}

/** Adds a comment (in Atlassian Document Format) to a Jira issue (QA-16). */
export async function addJiraComment(
  key: string,
  body: AdfNode,
  options: GetTicketOptions,
): Promise<JiraComment> {
  const issueKey = normalizeIssueKey(key);
  const response = await jiraRequest(
    `/rest/api/3/issue/${encodeURIComponent(issueKey)}/comment`,
    { key: issueKey, action: 'comment on', method: 'POST', body: { body } },
    options,
  );
  const { id } = (await response.json()) as { id: string };
  return {
    id,
    url: `${options.config.jira.baseUrl}/browse/${issueKey}?focusedCommentId=${id}`,
  };
}

/** One authenticated call to the Jira REST API, with clear errors for the usual failures. */
async function jiraRequest(
  pathAndQuery: string,
  request: { key: string; action: 'view' | 'comment on'; method?: 'GET' | 'POST'; body?: unknown },
  options: GetTicketOptions,
): Promise<Response> {
  const { jira, secrets } = options.config;
  const token = secrets.jiraApiToken;
  if (!token) {
    throw new JiraError(
      'JIRA_API_TOKEN is not set. Create one at https://id.atlassian.com/manage-profile/security/api-tokens ' +
        'and put it in your environment or in a .env file next to qa.config.yaml.',
    );
  }

  let response: Response;
  try {
    response = await (options.fetch ?? fetch)(new URL(`${jira.baseUrl}${pathAndQuery}`), {
      method: request.method ?? 'GET',
      headers: {
        Authorization: `Basic ${Buffer.from(`${jira.email}:${token}`).toString('base64')}`,
        Accept: 'application/json',
        ...(request.body !== undefined && { 'Content-Type': 'application/json' }),
      },
      ...(request.body !== undefined && { body: JSON.stringify(request.body) }),
      signal: AbortSignal.timeout(options.timeoutMs ?? 15_000),
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new JiraError(`Could not reach Jira at ${jira.baseUrl}: ${reason}`);
  }

  if (!response.ok) {
    throw new JiraError(
      await describeFailure(response, request.key, request.action, jira),
      response.status,
    );
  }
  return response;
}

/** Maps a raw Jira issue response to a {@link Ticket}. Exported for tests and fixtures. */
export function toTicket(issue: JiraIssueResponse, baseUrl: string): Ticket {
  const raw = issue.fields.description;
  const description = typeof raw === 'string' ? raw.trim() : adfToText(raw);
  return {
    key: issue.key,
    title: issue.fields.summary?.trim() || '(no title)',
    status: issue.fields.status?.name,
    type: issue.fields.issuetype?.name,
    url: `${baseUrl}/browse/${issue.key}`,
    description,
    acceptanceCriteria: extractAcceptanceCriteria(description),
  };
}

async function describeFailure(
  response: Response,
  key: string,
  action: 'view' | 'comment on',
  jira: { baseUrl: string; email: string },
): Promise<string> {
  const detail = await jiraErrorDetail(response);
  switch (response.status) {
    case 401:
      return `Jira rejected the credentials for ${jira.email} (401). Check jira.email in qa.config.yaml and JIRA_API_TOKEN.`;
    case 403:
      return `${jira.email} is not allowed to ${action} ${key} (403).${detail}`;
    case 404:
      return `Ticket ${key} was not found at ${jira.baseUrl} (404), or you do not have permission to see it.${detail}`;
    case 429:
      return `Jira is rate limiting requests (429). Wait a moment and try again.`;
    default:
      return `Jira returned ${response.status} ${response.statusText} for ${key}.${detail}`;
  }
}

async function jiraErrorDetail(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { errorMessages?: string[] };
    const messages = body.errorMessages?.filter(Boolean) ?? [];
    return messages.length > 0 ? ` Jira says: ${messages.join(' ')}` : '';
  } catch {
    return '';
  }
}
