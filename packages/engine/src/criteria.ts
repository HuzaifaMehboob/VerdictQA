/**
 * Pulls acceptance criteria out of a ticket description (as plain text from
 * {@link adfToText}, or any plain-text description).
 *
 * Strategy, in order:
 *  1. Find an "Acceptance criteria" section, whether it is a heading
 *     ("## Acceptance criteria") or a label line ("Acceptance Criteria:",
 *     "AC:"). The section ends at the next heading or label line.
 *     Inside it, take the list items; if there are none, take each non-empty line.
 *  2. No such section? Take every top-level list item in the description.
 *  3. Still nothing? Take Gherkin-style lines ("Given ... when ... then ...").
 *
 * Nested list items are folded into their parent criterion ("parent — child"),
 * so each criterion is one testable statement.
 */

const AC_LABEL = /^\s*(?:#{1,6}\s*)?(?:acceptance\s+criteria|a\.?c\.?)\s*:?\s*$/i;
const HEADING = /^\s*#{1,6}\s+\S/;
// A short line ending in a colon, like "Notes:" or "Out of scope:".
const LABEL_LINE = /^\s*[A-Za-z][\w ()/&-]{0,40}:\s*$/;
const LIST_ITEM = /^(\s*)(?:[-*•]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.*)$/;
const GHERKIN = /^\s*(?:given|when|then|scenario)\b/i;

export function extractAcceptanceCriteria(text: string): string[] {
  const lines = text.split(/\r?\n/);

  const start = lines.findIndex((line) => AC_LABEL.test(line));
  if (start !== -1) {
    const section: string[] = [];
    for (const line of lines.slice(start + 1)) {
      if (HEADING.test(line) || LABEL_LINE.test(line)) break;
      section.push(line);
    }
    const items = listItems(section);
    if (items.length > 0) return items;
    return section.map(clean).filter(Boolean);
  }

  const items = listItems(lines);
  if (items.length > 0) return items;

  return lines.filter((line) => GHERKIN.test(line)).map(clean);
}

/** Top-level list items, with nested items folded into their parent. */
function listItems(lines: string[]): string[] {
  const items: string[] = [];
  let baseIndent: number | undefined;

  for (const line of lines) {
    const match = LIST_ITEM.exec(line);
    if (!match) continue;
    const indent = match[1]?.length ?? 0;
    const text = clean(match[2] ?? '');
    if (!text) continue;

    baseIndent ??= indent;
    const last = items.length - 1;
    if (indent > baseIndent && last >= 0) {
      items[last] = `${items[last]} — ${text}`;
    } else {
      items.push(text);
    }
  }
  return items;
}

function clean(line: string): string {
  return line.replace(/^>\s?/, '').replace(/\s+/g, ' ').trim();
}
