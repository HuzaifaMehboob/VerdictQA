import { readFileSync } from 'node:fs';
import path from 'node:path';
import { extractAcceptanceCriteria } from './criteria';
import { JiraError, normalizeIssueKey, type Ticket } from './jira';

/**
 * Reads tickets from a Markdown file instead of Jira (see docs/jira-tickets.md).
 * Each ticket starts with a level-2 heading "## PD-1 · Title" (or "PD-1: Title");
 * everything up to the next such heading or a `---` line is its description.
 */
const TICKET_HEADING = /^##\s+([A-Z][A-Z0-9_]*-[1-9]\d*)\s*[·:—–-]\s*(.+?)\s*$/;

export function parseTicketsMarkdown(markdown: string, source = 'tickets.md'): Ticket[] {
  const tickets: Ticket[] = [];
  let current: { key: string; title: string; lines: string[] } | undefined;

  const finish = () => {
    if (!current) return;
    const description = current.lines.join('\n').trim();
    tickets.push({
      key: current.key,
      title: current.title,
      url: `${source}#${current.key.toLowerCase()}`,
      description,
      acceptanceCriteria: extractAcceptanceCriteria(description),
    });
    current = undefined;
  };

  for (const line of markdown.split(/\r?\n/)) {
    const heading = TICKET_HEADING.exec(line);
    if (heading) {
      finish();
      current = { key: heading[1]!, title: heading[2]!, lines: [] };
    } else if (/^---+\s*$/.test(line) || /^#{1,2}\s/.test(line)) {
      finish();
    } else {
      current?.lines.push(line);
    }
  }
  finish();
  return tickets;
}

export function loadTicketsFile(file: string): Ticket[] {
  const markdown = readFileSync(file, 'utf8');
  return parseTicketsMarkdown(markdown, path.basename(file));
}

/** A ticket lookup backed by a Markdown file, with the same errors as the Jira one. */
export function ticketsFileSource(file: string): (key: string) => Promise<Ticket> {
  const tickets = loadTicketsFile(file);
  return async (key) => {
    const normalized = normalizeIssueKey(key);
    const ticket = tickets.find((candidate) => candidate.key === normalized);
    if (!ticket) {
      throw new JiraError(
        `Ticket ${normalized} is not in ${file}. It has: ${tickets.map((t) => t.key).join(', ') || 'no tickets'}.`,
      );
    }
    return ticket;
  };
}
