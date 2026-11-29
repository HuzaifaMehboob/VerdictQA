import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConfigError, loadConfig, parseConfig, type QaConfigInput } from '../src/index';

const valid: QaConfigInput = {
  models: {
    parse: 'claude-haiku-5-5',
    plan: 'claude-sonnet-5-5',
    repair: 'claude-sonnet-5-5',
    summarize: 'claude-haiku-5-5',
  },
  usage: { maxPerRun: 50 },
  target: { stagingUrl: 'https://qa-demo.vercel.app' },
  jira: { baseUrl: 'https://example.atlassian.net/', email: 'qa@example.com' },
};

const validYaml = `
models:
  parse: claude-haiku-5-5
  plan: claude-sonnet-5-5
  repair: claude-sonnet-5-5
  summarize: claude-haiku-5-5
usage:
  maxPerRun: 50
jira:
  baseUrl: https://example.atlassian.net
  email: qa@example.com
`;

describe('parseConfig', () => {
  it('accepts a valid config and applies defaults', () => {
    const config = parseConfig(valid);
    expect(config.target.allowProduction).toBe(false);
    expect(config.target.stagingUrl).toBe('https://qa-demo.vercel.app');
    expect(config.jira.baseUrl).toBe('https://example.atlassian.net');
  });

  it('defaults the whole target block when it is left out', () => {
    const { target: _target, ...rest } = valid;
    expect(parseConfig(rest).target).toEqual({ productionUrls: [], allowProduction: false });
    expect(parseConfig(rest).smoke).toEqual({ pages: ['/'] });
  });

  it('fails with a clear message naming a missing field', () => {
    const { email: _email, ...jira } = valid.jira;
    expect(() => parseConfig({ ...valid, jira }, 'qa.config.yaml')).toThrowError(ConfigError);
    expect(() => parseConfig({ ...valid, jira }, 'qa.config.yaml')).toThrowError(
      /Invalid config in qa\.config\.yaml:\n\s+- jira\.email: /,
    );
  });

  it('lists every problem at once', () => {
    let message = '';
    try {
      parseConfig({ usage: { maxPerRun: 0 } });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain('models:');
    expect(message).toContain('usage.maxPerRun:');
    expect(message).toContain('jira:');
  });

  it('rejects a bad email, a non-http URL, and unknown keys', () => {
    expect(() => parseConfig({ ...valid, jira: { ...valid.jira, email: 'nope' } })).toThrowError(
      /jira\.email/,
    );
    expect(() =>
      parseConfig({ ...valid, target: { stagingUrl: 'ftp://staging.example.com' } }),
    ).toThrowError(/target\.stagingUrl/);
    expect(() =>
      parseConfig({ ...valid, jira: { ...valid.jira, apiToken: 'secret' } }),
    ).toThrowError(/apiToken/);
  });
});

describe('loadConfig', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'qa-config-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('reads the file, finds it from a sub-folder, and takes the token from the environment', () => {
    writeFileSync(path.join(dir, 'qa.config.yaml'), validYaml);
    const nested = path.join(dir, 'packages', 'engine');
    mkdirSync(nested, { recursive: true });

    const config = loadConfig({ cwd: nested, env: { JIRA_API_TOKEN: ' token-123 ' } });

    expect(config.jira.email).toBe('qa@example.com');
    expect(config.secrets.jiraApiToken).toBe('token-123');
    expect(config.source).toBe(path.join(dir, 'qa.config.yaml'));
  });

  it('leaves the token unset when the variable is missing', () => {
    writeFileSync(path.join(dir, 'qa.config.yaml'), validYaml);
    expect(loadConfig({ cwd: dir, env: {} }).secrets).toEqual({});
  });

  it('honours QA_CONFIG', () => {
    writeFileSync(path.join(dir, 'custom.yaml'), validYaml);
    const config = loadConfig({ cwd: dir, env: { QA_CONFIG: 'custom.yaml' } });
    expect(config.source).toBe(path.join(dir, 'custom.yaml'));
  });

  it('explains what to do when there is no config file', () => {
    expect(() => loadConfig({ cwd: dir, env: {} })).toThrowError(/No qa\.config\.yaml found/);
  });

  it('reports YAML syntax errors', () => {
    writeFileSync(path.join(dir, 'qa.config.yaml'), 'models: [unclosed');
    expect(() => loadConfig({ cwd: dir, env: {} })).toThrowError(/Could not parse .* as YAML/);
  });
});
