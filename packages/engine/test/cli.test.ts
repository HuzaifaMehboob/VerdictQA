import { ConfigError, parseConfig, type LoadedConfig } from '@qa/shared';
import { describe, expect, it, vi } from 'vitest';
import { run, type CliIo } from '../src/cli';
import issue from './fixtures/issue-PD-1.json';

const config: LoadedConfig = {
  ...parseConfig({
    models: { parse: 'm', plan: 'm', repair: 'm', summarize: 'm' },
    usage: { maxPerRun: 10 },
    jira: { baseUrl: 'https://example.atlassian.net', email: 'qa@example.com' },
  }),
  secrets: { jiraApiToken: 'token-123' },
  source: 'qa.config.yaml',
};

function makeIo(overrides: Partial<CliIo> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = {
    stdout: (text) => out.push(text),
    stderr: (text) => err.push(text),
    cwd: '/repo',
    env: {},
    loadConfig: () => config,
    fetch: vi.fn<typeof fetch>(async () => Response.json(issue)),
    ...overrides,
  };
  return { io, out, err };
}

describe('qa CLI', () => {
  it('qa ticket PD-1 prints the title and the criteria list', async () => {
    const { io, out } = makeIo();
    expect(await run(['ticket', 'PD-1'], io)).toBe(0);
    expect(out.join('\n')).toBe(
      [
        'PD-1: Add item',
        'Story · To Do',
        'https://example.atlassian.net/browse/PD-1',
        '',
        'Acceptance criteria (4):',
        '  1. Given I type a name and press Add, the item appears at the top of the list',
        '  2. Given the name is empty, the Add button is disabled',
        '  3. Given I added an item, the input is cleared and keeps focus — so I can add another one right away',
        '  4. Given I reload the page, the items I added are still there',
      ].join('\n'),
    );
  });

  it('prints JSON with --json', async () => {
    const { io, out } = makeIo();
    expect(await run(['ticket', 'PD-1', '--json'], io)).toBe(0);
    const ticket = JSON.parse(out[0]!);
    expect(ticket.key).toBe('PD-1');
    expect(ticket.acceptanceCriteria).toHaveLength(4);
  });

  it('passes --config through to the loader', async () => {
    const loadConfig = vi.fn(() => config);
    const { io } = makeIo({ loadConfig });
    await run(['ticket', 'PD-1', '--config', 'other.yaml'], io);
    expect(loadConfig).toHaveBeenCalledWith(expect.objectContaining({ path: 'other.yaml' }));
  });

  it('shows usage for help, and exits 2 for bad input', async () => {
    expect(await run(['--help'], makeIo().io)).toBe(0);
    expect(await run([], makeIo().io)).toBe(2);
    expect(await run(['ticket'], makeIo().io)).toBe(2);
    expect(await run(['ticket', 'PD-1', 'PD-2'], makeIo().io)).toBe(2);
    expect(await run(['nope'], makeIo().io)).toBe(2);
    expect(await run(['--bogus'], makeIo().io)).toBe(2);
  });

  it('prints config and Jira errors without a stack trace and exits 1', async () => {
    const broken = makeIo({
      loadConfig: () => {
        throw new ConfigError('Invalid config in qa.config.yaml:\n  - jira.email: Invalid email');
      },
    });
    expect(await run(['ticket', 'PD-1'], broken.io)).toBe(1);
    expect(broken.err[0]).toMatch(/^Error: Invalid config/);

    const notFound = makeIo({
      fetch: vi.fn<typeof fetch>(async () => Response.json({ errorMessages: [] }, { status: 404 })),
    });
    expect(await run(['ticket', 'PD-404'], notFound.io)).toBe(1);
    expect(notFound.err[0]).toMatch(/PD-404 was not found/);
  });
});
