import { existsSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { ConfigError, findConfigFile, loadConfig, type LoadedConfig } from '@qa/shared';
import { getTicket, JiraError, type Ticket } from './jira';

const USAGE = `Usage: qa <command> [options]

Commands:
  ticket <KEY>     Show a Jira ticket's title and acceptance criteria (e.g. qa ticket PD-1)

Options:
  --json           Print machine-readable JSON instead of text
  --config <path>  Use this config file instead of the nearest qa.config.yaml
  -h, --help       Show this help

Secrets are read from the environment (JIRA_API_TOKEN). A .env file in the
current folder or next to qa.config.yaml is loaded automatically.`;

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** Injected for tests. */
  loadConfig?: (options: { path?: string; cwd: string; env: NodeJS.ProcessEnv }) => LoadedConfig;
  fetch?: typeof fetch;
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

  try {
    switch (command) {
      case 'ticket': {
        const [key, extra] = rest;
        if (!key || extra) {
          io.stderr(`qa ticket needs exactly one ticket key, for example: qa ticket PD-1`);
          return 2;
        }
        const config = (io.loadConfig ?? loadConfig)({
          path: values.config,
          cwd: io.cwd,
          env: io.env,
        });
        const ticket = await getTicket(key, { config, fetch: io.fetch });
        io.stdout(values.json ? JSON.stringify(ticket, null, 2) : formatTicket(ticket));
        return 0;
      }
      default:
        io.stderr(`Unknown command "${command}".\n\n${USAGE}`);
        return 2;
    }
  } catch (error) {
    if (error instanceof ConfigError || error instanceof JiraError) {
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
