import { describe, expect, it, vi } from 'vitest';
import { findIssueKey, getTicket, JiraError, normalizeIssueKey } from '../src/jira';
import issue from './fixtures/issue-PD-1.json';

const config = {
  jira: { baseUrl: 'https://example.atlassian.net', email: 'qa@example.com' },
  secrets: { jiraApiToken: 'token-123' },
};

function mockFetch(status: number, body: unknown) {
  return vi.fn<typeof fetch>(
    async () =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      }),
  );
}

describe('getTicket', () => {
  it('calls the v3 issue endpoint with basic auth and returns title and criteria', async () => {
    const fetch = mockFetch(200, issue);

    const ticket = await getTicket('pd-1', { config, fetch });

    const [url, init] = fetch.mock.calls[0]!;
    expect(String(url)).toBe(
      'https://example.atlassian.net/rest/api/3/issue/PD-1?fields=summary%2Cdescription%2Cstatus%2Cissuetype',
    );
    const headers = init?.headers as Record<string, string>;
    expect(headers.Authorization).toBe(
      `Basic ${Buffer.from('qa@example.com:token-123').toString('base64')}`,
    );
    expect(headers.Accept).toBe('application/json');

    expect(ticket).toMatchObject({
      key: 'PD-1',
      title: 'Add item',
      status: 'To Do',
      type: 'Story',
      url: 'https://example.atlassian.net/browse/PD-1',
    });
    expect(ticket.acceptanceCriteria).toEqual([
      'Given I type a name and press Add, the item appears at the top of the list',
      'Given the name is empty, the Add button is disabled',
      'Given I added an item, the input is cleared and keeps focus — so I can add another one right away',
      'Given I reload the page, the items I added are still there',
    ]);
  });

  it('explains a missing API token without calling Jira', async () => {
    const fetch = mockFetch(200, issue);
    await expect(getTicket('PD-1', { config: { ...config, secrets: {} }, fetch })).rejects.toThrow(
      /JIRA_API_TOKEN is not set/,
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    [401, /rejected the credentials/],
    [403, /not allowed to view PD-1/],
    [404, /PD-1 was not found.*Jira says: Issue does not exist/],
    [429, /rate limiting/],
    [500, /Jira returned 500/],
  ])('turns HTTP %i into a clear JiraError', async (status, message) => {
    const fetch = mockFetch(status, { errorMessages: ['Issue does not exist'] });
    const promise = getTicket('PD-1', { config, fetch });
    await expect(promise).rejects.toBeInstanceOf(JiraError);
    await expect(getTicket('PD-1', { config, fetch })).rejects.toThrow(message);
  });

  it('reports network failures', async () => {
    const failingFetch = vi.fn<typeof fetch>(async () => {
      throw new TypeError('fetch failed');
    });
    await expect(getTicket('PD-1', { config, fetch: failingFetch })).rejects.toThrow(
      /Could not reach Jira at https:\/\/example\.atlassian\.net: fetch failed/,
    );
  });

  it('handles a ticket without a description', async () => {
    const fetch = mockFetch(200, { key: 'PD-9', fields: { summary: 'Empty', description: null } });
    const ticket = await getTicket('PD-9', { config, fetch });
    expect(ticket.description).toBe('');
    expect(ticket.acceptanceCriteria).toEqual([]);
  });
});

describe('normalizeIssueKey', () => {
  it('upper-cases and trims valid keys', () => {
    expect(normalizeIssueKey(' pd-12 ')).toBe('PD-12');
  });

  it.each(['PD', 'PD-', 'PD-0', '1PD-1', 'PD-1/../x', 'PD 1'])('rejects %s', (key) => {
    expect(() => normalizeIssueKey(key)).toThrow(/not a Jira issue key/);
  });
});

describe('findIssueKey', () => {
  it('finds the key in a branch name', () => {
    expect(findIssueKey('feature/PD-12-add-item')).toBe('PD-12');
  });

  it('finds the key in a PR title', () => {
    expect(findIssueKey('PD-12: Add item')).toBe('PD-12');
  });

  it('uses the first text that has a key, so the branch wins over the title', () => {
    expect(findIssueKey('feature/PD-7-delete', 'PD-12: Add item')).toBe('PD-7');
    expect(findIssueKey('feature/add-item', 'PD-12: Add item')).toBe('PD-12');
  });

  it('returns undefined when there is no key', () => {
    expect(findIssueKey('feature/add-item', 'Add item')).toBeUndefined();
    expect(findIssueKey(undefined, '')).toBeUndefined();
    expect(findIssueKey('pd-12-lowercase')).toBeUndefined();
  });
});
