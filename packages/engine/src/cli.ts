import { existsSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { ConfigError, findConfigFile, loadConfig, type LoadedConfig } from '@qa/shared';
import { ClaudeError, claudeAsk, type Ask } from './claude';
import { generateSpecs } from './generate';
import { getTicket, JiraError, type Ticket } from './jira';
import { parseCriteria, ParseError, type Criterion } from './parse';
import { PlanError } from './plan';
import { loadTicketsFile, ticketsFileSource } from './tickets-file';

const DEFAULT_BASE_URL = 'http://localhost:5173';

const USAGE = `Usage: qa <command> [options]

Commands:
  ticket <KEY>          Show a ticket's title and acceptance criteria
  parse <KEY>           Turn a ticket's criteria into JSON with the parse model (flags vague ones)
  generate <KEY...>     Write Playwright tests to tests/qa/<KEY>.spec.ts with the plan model
  generate --all        ...for every ticket in the --tickets file

Options:
  --tickets <file.md>   Read tickets from a Markdown file instead of Jira (e.g. docs/jira-tickets.md)
  --base-url <url>      App under test for generated tests (default: target.stagingUrl, then ${DEFAULT_BASE_URL})
  --out <dir>           Where generate writes spec files (default: tests/qa next to qa.config.yaml)
  --json                Print machine-readable JSON instead of text
  --config <path>       Use this config file instead of the nearest qa.config.yaml
  -h, --help            Show this help

Secrets are read from the environment (JIRA_API_TOKEN). A .env file in the
current folder or next to qa.config.yaml is loaded automatically. Claude is
called through the Claude Code CLI ("claude"), using its login.`;

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** Injected for tests. */
  loadConfig?: (options: { path?: string; cwd: string; env: NodeJS.ProcessEnv }) => LoadedConfig;
  fetch?: typeof fetch;
  ask?: Ask;
}

/** Runs the CLI and returns the process exit code. */
export async function run(argv: string[], io: CliIo): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        json: { type: 'boolean', default: false },
        config: { type: 'string' },
        tickets: { type: 'string' },
        'base-url': { type: 'string' },
        out: { type: 'string' },
        all: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
    });
  } catch (error) {
    io.stderr(`${(error as Error).message}\n\n${USAGE}`);
    return 2;
  }

  const { values, positionals } = parsed;
  const [command, ...rest] = positionals;

  if (values.help || !command || command === 'help') {
    io.stdout(USAGE);
    return command || values.help ? 0 : 2;
  }
  if (!['ticket', 'parse', 'generate'].includes(command)) {
    io.stderr(`Unknown command "${command}".\n\n${USAGE}`);
    return 2;
  }

  const ticketsFile = values.tickets ? path.resolve(io.cwd, values.tickets) : undefined;
  if (command !== 'generate' || !values.all) {
    if (rest.length === 0 || (command !== 'generate' && rest.length > 1)) {
      const what =
        command === 'generate' ? 'one or more ticket keys (or --all)' : 'exactly one ticket key';
      io.stderr(`qa ${command} needs ${what}, for example: qa ${command} PD-1`);
      return 2;
    }
  } else if (!ticketsFile) {
    io.stderr('qa generate --all needs --tickets <file.md>.');
    return 2;
  }

  try {
    const config = (io.loadConfig ?? loadConfig)({ path: values.config, cwd: io.cwd, env: io.env });
    const lookup = ticketsFile
      ? ticketsFileSource(ticketsFile)
      : (key: string) => getTicket(key, { config, fetch: io.fetch });
    const ask = io.ask ?? claudeAsk({ log: io.stderr });

    switch (command) {
      case 'ticket': {
        const ticket = await lookup(rest[0]!);
        io.stdout(values.json ? JSON.stringify(ticket, null, 2) : formatTicket(ticket));
        return 0;
      }

      case 'parse': {
        const ticket = await lookup(rest[0]!);
        const criteria = await parseCriteria(ticket, { ask, model: config.models.parse });
        io.stdout(
          values.json ? JSON.stringify(criteria, null, 2) : formatCriteria(ticket, criteria),
        );
        return 0;
      }

      case 'generate': {
        const keys = values.all ? loadTicketsFile(ticketsFile!).map((t) => t.key) : rest;
        const root = path.resolve(io.cwd, path.dirname(config.source));
        const outDir = values.out
          ? path.resolve(io.cwd, values.out)
          : path.join(root, 'tests', 'qa');
        const results = await generateSpecs(keys, {
          getTicket: lookup,
          ask,
          models: config.models,
          baseUrl: values['base-url'] ?? config.target.stagingUrl ?? DEFAULT_BASE_URL,
          outDir,
          log: io.stderr,
        });
        if (values.json) {
          io.stdout(JSON.stringify(results, null, 2));
        } else {
          for (const result of results) {
            const vague = result.vague ? `, ${result.vague} vague (marked fixme)` : '';
            io.stdout(
              `${result.key}: ${result.tests} tests${vague} → ${path.relative(io.cwd, result.file)}`,
            );
          }
        }
        return 0;
      }
    }
    return 2;
  } catch (error) {
    if (
      error instanceof ConfigError ||
      error instanceof JiraError ||
      error instanceof ClaudeError ||
      error instanceof ParseError ||
      error instanceof PlanError
    ) {
      io.stderr(`Error: ${error.message}`);
      return 1;
    }
    throw error;
  }
}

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

/**
 * Loads `.env` from the current folder and from the folder holding the config
 * file. Variables already set in the environment win.
 */
export function loadDotEnv(cwd: string, configPath?: string): void {
  const configFile = configPath ? path.resolve(cwd, configPath) : findConfigFile(cwd);
  const candidates = new Set([path.join(cwd, '.env')]);
  if (configFile) candidates.add(path.join(path.dirname(configFile), '.env'));

  for (const file of candidates) {
    if (existsSync(file)) process.loadEnvFile(file);
  }
}
