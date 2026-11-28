import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Ask } from './claude';
import type { Ticket } from './jira';
import { ticketHash, writeSpecMeta } from './meta';
import { parseCriteria, type Criterion } from './parse';
import { fetchPageSnapshot, writeTest } from './plan';
import { buildSpecFile, type SpecEntry } from './spec';

export interface GenerateOptions {
  getTicket: (key: string) => Promise<Ticket>;
  ask: Ask;
  models: { parse: string; plan: string };
  baseUrl: string;
  /** Folder the spec files go in, e.g. `<repo>/tests/qa`. */
  outDir: string;
  /** How many tests to write at the same time. */
  concurrency?: number;
  /** Cleaned HTML of the app's start page for the plan prompt. Fetched from baseUrl when omitted. */
  pageHtml?: string;
  /** Used to fetch the page snapshot. Injected for tests. */
  fetch?: typeof fetch;
  /** Extra headers for requests to the app, e.g. the Vercel protection bypass. */
  headers?: Record<string, string>;
  log?: (line: string) => void;
}

export interface GeneratedSpec {
  key: string;
  file: string;
  criteria: Criterion[];
  tests: number;
  vague: number;
}

export function specPathFor(outDir: string, ticketKey: string): string {
  return path.join(outDir, `${ticketKey}.spec.ts`);
}

/** Ticket → criteria (parse model) → one test per clear criterion (plan model) → spec file. */
export async function generateSpec(key: string, options: GenerateOptions): Promise<GeneratedSpec> {
  const log = options.log ?? (() => {});
  const ticket = await options.getTicket(key);
  const criteria = await parseCriteria(ticket, { ask: options.ask, model: options.models.parse });
  const clear = criteria.filter((criterion) => !criterion.vague);
  log(`${ticket.key}: ${criteria.length} criteria, ${criteria.length - clear.length} vague`);

  const codes = await mapLimited(clear, options.concurrency ?? 3, (criterion) =>
    writeTest(
      { ticket, criterion, baseUrl: options.baseUrl, pageHtml: options.pageHtml },
      { ask: options.ask, model: options.models.plan },
    ),
  );
  const codeById = new Map(clear.map((criterion, index) => [criterion.id, codes[index]]));
  const entries: SpecEntry[] = criteria.map((criterion) => ({
    criterion,
    code: codeById.get(criterion.id),
  }));

  const file = specPathFor(options.outDir, ticket.key);
  const content = await buildSpecFile(ticket, entries, file);
  await mkdir(options.outDir, { recursive: true });
  await writeFile(file, content, 'utf8');
  await writeSpecMeta(file, {
    ticket: ticket.key,
    title: ticket.title,
    hash: ticketHash(ticket),
    criteria,
    models: { parse: options.models.parse, plan: options.models.plan },
    generatedAt: new Date().toISOString(),
  });
  log(`${ticket.key}: wrote ${file}`);

  return {
    key: ticket.key,
    file,
    criteria,
    tests: clear.length,
    vague: criteria.length - clear.length,
  };
}

/** Generates specs for several tickets, one ticket at a time. */
export async function generateSpecs(
  keys: string[],
  options: GenerateOptions,
): Promise<GeneratedSpec[]> {
  const pageHtml =
    options.pageHtml ??
    (await fetchPageSnapshot(options.baseUrl, { fetch: options.fetch, headers: options.headers }));
  options.log?.(
    pageHtml
      ? `Page snapshot: ${pageHtml.length} characters from ${options.baseUrl}`
      : `Page snapshot: ${options.baseUrl} is not reachable, so tests are written without the page HTML`,
  );
  const results: GeneratedSpec[] = [];
  for (const key of keys) results.push(await generateSpec(key, { ...options, pageHtml }));
  return results;
}

async function mapLimited<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]!);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  return results;
}
