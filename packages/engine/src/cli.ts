import { existsSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { ConfigError, findConfigFile, loadConfig, type LoadedConfig } from '@qa/shared';
import {
  askClaude,
  ClaudeError,
  type Ask,
  type AskClaudeRequest,
  type ClaudeAnswer,
} from './claude';
import { formatCriteria, formatRun, formatSmoke, formatTicket } from './format';
import { generateSpecs } from './generate';
import { getTicket, JiraError, type Ticket } from './jira';
import { parseCriteria, ParseError } from './parse';
import { PlanError } from './plan';
import { runTickets, type RunTicketsOptions } from './run';
import { RunError } from './runner';
import { runSmoke } from './smoke';
import { assertSafeTarget, TargetError } from './target';
import { loadTicketsFile, ticketsFileSource } from './tickets-file';
import { TriageError } from './triage';
import { UsageLimitError, UsageMeter } from './usage';
import { assertNotBlockedByVercel, vercelBypassHeaders } from './vercel';

const DEFAULT_BASE_URL = 'http://localhost:5173';

const USAGE = `Usage: qa <command> [options]

Commands:
  ticket <KEY>          Show a ticket's title and acceptance criteria
  parse <KEY>           Turn a ticket's criteria into JSON with the parse model (flags vague ones)
  generate <KEY...>     Write Playwright tests to tests/qa/<KEY>.spec.ts with the plan model
  run <KEY...>          Read → parse → reuse or write tests → run → triage and repair failures →
                        report. Saves runs/<runId>/. Exits 1 when a real bug is found.

  Keys can also be given as --ticket <KEY> (repeatable). generate and run take
  --all to use every ticket in the --tickets file.

Options:
  --tickets <file.md>   Read tickets from a Markdown file instead of Jira (e.g. docs/jira-tickets.md)
  --url <url>           App under test (default: target.stagingUrl, then ${DEFAULT_BASE_URL});
                        --base-url is the same option
  --regenerate          run: write new tests even for unchanged tickets
  --smoke               run: only open the pages in smoke.pages and check they load without
                        console errors; never clicks or types, so it may target production
  --out <dir>           Folder of generated specs (default: tests/qa next to qa.config.yaml)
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
  /** Replaces the Claude Code call; every call still goes through the usage meter. */
  claude?: (request: AskClaudeRequest) => Promise<ClaudeAnswer>;
  runPlaywright?: RunTicketsOptions['runPlaywright'];
  runSmoke?: typeof runSmoke;
}

const OPTIONS = {
  json: { type: 'boolean', default: false },
  config: { type: 'string' },
  tickets: { type: 'string' },
  ticket: { type: 'string', multiple: true },
  url: { type: 'string' },
  'base-url': { type: 'string' },
  out: { type: 'string' },
  all: { type: 'boolean', default: false },
  regenerate: { type: 'boolean', default: false },
  smoke: { type: 'boolean', default: false },
  help: { type: 'boolean', short: 'h', default: false },
} as const;

type Values = ReturnType<typeof parseArgs<{ options: typeof OPTIONS }>>['values'];

/** Everything a command needs, resolved once from the arguments and config. */
interface Context {
  io: CliIo;
  values: Values;
  keys: string[];
  config: LoadedConfig;
  lookup: (key: string) => Promise<Ticket>;
  ask: Ask;
  /** Counts every model call; stops at usage.maxPerRun. */
  usage: UsageMeter;
  root: string;
  testsDir: string;
  baseUrl: string;
  /** Sent with every request to the app (the Vercel protection bypass, when configured). */
  headers: Record<string, string>;
}

type Command = (context: Context) => Promise<number>;

const COMMANDS: Record<string, { command: Command; multiple: boolean }> = {
  ticket: { command: ticketCommand, multiple: false },
  parse: { command: parseCommand, multiple: false },
  generate: { command: generateCommand, multiple: true },
  run: { command: runCommand, multiple: true },
};

const KNOWN_ERRORS = [
  ConfigError,
  JiraError,
  ClaudeError,
  ParseError,
  PlanError,
  RunError,
  TargetError,
  TriageError,
  UsageLimitError,
];

/** Runs the CLI and returns the process exit code. */
export async function run(argv: string[], io: CliIo): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, options: OPTIONS });
  } catch (error) {
    io.stderr(`${(error as Error).message}\n\n${USAGE}`);
    return 2;
  }

  const { values, positionals } = parsed;
  const [name, ...positionalKeys] = positionals;
  const keys = [...positionalKeys, ...(values.ticket ?? [])];
  if (values.help || !name || name === 'help') {
    io.stdout(USAGE);
    return name || values.help ? 0 : 2;
  }
  const entry = COMMANDS[name];
  if (!entry) {
    io.stderr(`Unknown command "${name}".\n\n${USAGE}`);
    return 2;
  }

  const ticketsFile = values.tickets ? path.resolve(io.cwd, values.tickets) : undefined;
  const smoke = name === 'run' && values.smoke;
  const usageError = smoke
    ? undefined
    : checkKeys(name, entry.multiple, keys, values.all, ticketsFile);
  if (usageError) {
    io.stderr(usageError);
    return 2;
  }

  try {
    const config = (io.loadConfig ?? loadConfig)({ path: values.config, cwd: io.cwd, env: io.env });
    const root = path.resolve(io.cwd, path.dirname(config.source));
    const usage = new UsageMeter(config.usage.maxPerRun);
    const context: Context = {
      io,
      values,
      keys: values.all && ticketsFile ? loadTicketsFile(ticketsFile).map((t) => t.key) : keys,
      config,
      lookup: ticketsFile
        ? ticketsFileSource(ticketsFile)
        : (key) => getTicket(key, { config, fetch: io.fetch }),
      ask: usage.wrap(io.claude ?? ((request) => askClaude(request, { log: io.stderr }))),
      usage,
      root,
      testsDir: values.out ? path.resolve(io.cwd, values.out) : path.join(root, 'tests', 'qa'),
      baseUrl: values.url ?? values['base-url'] ?? config.target.stagingUrl ?? DEFAULT_BASE_URL,
      headers: vercelBypassHeaders(io.env),
    };
    return await entry.command(context);
  } catch (error) {
    if (KNOWN_ERRORS.some((type) => error instanceof type)) {
      io.stderr(`Error: ${(error as Error).message}`);
      return 1;
    }
    throw error;
  }
}

function checkKeys(
  name: string,
  multiple: boolean,
  keys: string[],
  all: boolean,
  ticketsFile: string | undefined,
): string | undefined {
  if (multiple && all) {
    return ticketsFile ? undefined : `qa ${name} --all needs --tickets <file.md>.`;
  }
  if (keys.length === 0 || (!multiple && keys.length > 1)) {
    const what = multiple ? 'one or more ticket keys (or --all)' : 'exactly one ticket key';
    return `qa ${name} needs ${what}, for example: qa ${name} PD-1`;
  }
  return undefined;
}

async function ticketCommand({ io, values, keys, lookup }: Context): Promise<number> {
  const ticket = await lookup(keys[0]!);
  io.stdout(values.json ? JSON.stringify(ticket, null, 2) : formatTicket(ticket));
  return 0;
}

async function parseCommand({ io, values, keys, lookup, ask, config }: Context): Promise<number> {
  const ticket = await lookup(keys[0]!);
  const criteria = await parseCriteria(ticket, { ask, model: config.models.parse });
  io.stdout(values.json ? JSON.stringify(criteria, null, 2) : formatCriteria(ticket, criteria));
  return 0;
}

async function generateCommand(context: Context): Promise<number> {
  const { io, values } = context;
  await assertNotBlockedByVercel(context.baseUrl, { headers: context.headers, fetch: io.fetch });
  const results = await generateSpecs(context.keys, {
    getTicket: context.lookup,
    ask: context.ask,
    models: context.config.models,
    baseUrl: context.baseUrl,
    outDir: context.testsDir,
    fetch: io.fetch,
    headers: context.headers,
    log: io.stderr,
  });
  if (values.json) {
    io.stdout(JSON.stringify(results, null, 2));
    return 0;
  }
  for (const result of results) {
    const vague = result.vague ? `, ${result.vague} vague (marked fixme)` : '';
    io.stdout(
      `${result.key}: ${result.tests} tests${vague} → ${path.relative(io.cwd, result.file)}`,
    );
  }
  return 0;
}

async function runCommand(context: Context): Promise<number> {
  const { io, values, config } = context;
  if (values.smoke) return smokeCommand(context);
  assertSafeTarget(context.baseUrl, config.target);
  await assertNotBlockedByVercel(context.baseUrl, { headers: context.headers, fetch: io.fetch });
  const { specs, run } = await runTickets(context.keys, {
    getTicket: context.lookup,
    ask: context.ask,
    models: config.models,
    baseUrl: context.baseUrl,
    testsDir: context.testsDir,
    root: context.root,
    runsDir: path.join(context.root, 'runs'),
    regenerate: values.regenerate,
    fetch: io.fetch,
    headers: context.headers,
    runPlaywright: io.runPlaywright,
    usage: context.usage,
    log: io.stderr,
  });
  io.stdout(values.json ? JSON.stringify(run, null, 2) : formatRun(run, specs));
  // A real bug fails the command (for CI); so does a run that could not test or finish.
  return run.counts.realBugs > 0 || run.errors.length > 0 || run.stoppedBy ? 1 : 0;
}

/** `qa run --smoke`: opens the configured pages only, so it is allowed on production URLs. */
async function smokeCommand({
  io,
  values,
  config,
  baseUrl,
  headers,
  root,
}: Context): Promise<number> {
  await assertNotBlockedByVercel(baseUrl, { headers, fetch: io.fetch });
  const run = await (io.runSmoke ?? runSmoke)({
    baseUrl,
    pages: config.smoke.pages,
    root,
    runsDir: path.join(root, 'runs'),
    headers,
  });
  io.stdout(values.json ? JSON.stringify(run, null, 2) : formatSmoke(run));
  return run.failed > 0 ? 1 : 0;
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
