import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ProcessRunner } from '@qa/engine';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Entry } from '../src/dataset';
import { PrUnavailableError, fetchPr, gitEnv, githubToken } from '../src/fetch-pr';

const TOKEN = 'test-token-value';

const entry: Entry = {
  id: 'acme-widgets-1',
  repo: 'acme/widgets',
  pr: 1,
  title: 't',
  description: '',
  baseSha: 'a'.repeat(40),
  headSha: 'b'.repeat(40),
  bugs: [],
};

type Call = { command: string; args: string[]; env?: NodeJS.ProcessEnv };

/** Records every call; `gh auth token` answers with `token`, a `git fetch` with `fetchErr`. */
function fakeRunner(opts: { token?: string; fetchErr?: string } = {}) {
  const calls: Call[] = [];
  const run: ProcessRunner = async (command, args, { env }) => {
    calls.push({ command, args, env });
    if (command === 'gh' && args[0] === 'auth') {
      return opts.token
        ? { code: 0, stdout: `${opts.token}\n`, stderr: '' }
        : { code: 1, stdout: '', stderr: 'not logged in' };
    }
    if (command === 'git' && args[0] === 'fetch' && opts.fetchErr) {
      return { code: 128, stdout: '', stderr: opts.fetchErr };
    }
    return { code: 0, stdout: command === 'gh' ? 'diff --git a/x b/x\n' : '', stderr: '' };
  };
  return { run, calls };
}

let workDir: string;
beforeEach(async () => {
  workDir = await mkdtemp(path.join(tmpdir(), 'eval-fetch-'));
});
afterEach(async () => {
  await rm(workDir, { recursive: true, force: true });
});

describe('gitEnv', () => {
  it('never prompts and adds no auth without a token', () => {
    const env = gitEnv();
    expect(env.GIT_TERMINAL_PROMPT).toBe('0');
    expect(env.GIT_CONFIG_COUNT).toBeUndefined();
  });

  it('puts the token in a github.com auth header, base64 encoded', () => {
    const env = gitEnv(TOKEN);
    expect(env.GIT_CONFIG_KEY_0).toBe('http.https://github.com/.extraheader');
    const basic = Buffer.from(`x-access-token:${TOKEN}`).toString('base64');
    expect(env.GIT_CONFIG_VALUE_0).toBe(`AUTHORIZATION: basic ${basic}`);
  });
});

describe('githubToken', () => {
  it('returns the logged-in token, or nothing', async () => {
    expect(await githubToken(fakeRunner({ token: TOKEN }).run)).toBe(TOKEN);
    expect(await githubToken(fakeRunner().run)).toBeUndefined();
  });
});

describe('fetchPr', () => {
  it('fetches a private repo with the token in the env only, never in an argument', async () => {
    const { run, calls } = fakeRunner({ token: TOKEN });
    const { diff, dir } = await fetchPr(entry, workDir, 0, run);
    expect(diff).toContain('diff --git');
    expect(dir).toBe(path.join(workDir, entry.id));
    const gitCalls = calls.filter((call) => call.command === 'git');
    expect(gitCalls.map((call) => call.args[0])).toEqual(['init', 'config', 'fetch', 'checkout']);
    for (const call of calls) expect(call.args.join(' ')).not.toContain(TOKEN);
    expect(gitCalls.every((call) => call.env?.GIT_CONFIG_COUNT === '1')).toBe(true);
    expect(gitCalls[2]!.args).toContain('https://github.com/acme/widgets.git');
  });

  it('fetches the base history, without file contents, only for flows that use it', async () => {
    const plain = fakeRunner();
    await fetchPr(entry, workDir, 0, plain.run);
    expect(plain.calls.some((call) => call.args.includes('--filter=blob:none'))).toBe(false);
    const { run, calls } = fakeRunner();
    await fetchPr(entry, workDir, 300, run);
    const history = calls.find((call) => call.args.includes('--filter=blob:none'))!;
    expect(history.args.slice(-3)).toEqual([
      '300',
      'https://github.com/acme/widgets.git',
      entry.baseSha,
    ]);
  });

  it('works without a login, for public repos', async () => {
    const { run, calls } = fakeRunner();
    await fetchPr(entry, workDir, 0, run);
    const fetch = calls.find((call) => call.command === 'git' && call.args[0] === 'fetch');
    expect(fetch?.env?.GIT_CONFIG_COUNT).toBeUndefined();
  });

  it('marks a missing commit as unavailable and hides the token in the error', async () => {
    const { run } = fakeRunner({
      token: TOKEN,
      fetchErr: `fatal: couldn't find remote ref (auth ${TOKEN})`,
    });
    const error = await fetchPr(entry, workDir, 0, run).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PrUnavailableError);
    expect((error as Error).message).not.toContain(TOKEN);
  });

  it('caches the diff under the head SHA, so a changed entry is fetched again', async () => {
    const first = fakeRunner();
    await fetchPr(entry, workDir, 0, first.run);
    const second = fakeRunner();
    await fetchPr(entry, workDir, 0, second.run);
    expect(second.calls.some((call) => call.args[0] === 'api')).toBe(false);
    const moved = fakeRunner();
    await fetchPr({ ...entry, headSha: 'c'.repeat(40) }, workDir, 0, moved.run);
    expect(moved.calls.some((call) => call.args[0] === 'api')).toBe(true);
  });
});
