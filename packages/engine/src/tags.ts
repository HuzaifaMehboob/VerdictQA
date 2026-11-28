/**
 * Every generated test title starts with a tag naming its ticket and
 * criterion, e.g. "[PD-1#AC2] Add button is disabled when input is empty".
 * The runner uses it to map Playwright results back to criteria.
 */

export interface CriterionRef {
  ticketKey: string;
  criterionId: string;
}

const TAG = /^\[([A-Z][A-Z0-9_]*-[1-9]\d*)#([A-Za-z0-9_-]+)\]\s*/;

export function criterionTag({ ticketKey, criterionId }: CriterionRef): string {
  return `[${ticketKey}#${criterionId}]`;
}

/** Reads the tag at the start of a title. Returns the ref and the title without the tag. */
export function parseCriterionTag(title: string): { ref?: CriterionRef; title: string } {
  const match = TAG.exec(title);
  if (!match) return { title };
  return {
    ref: { ticketKey: match[1]!, criterionId: match[2]! },
    title: title.slice(match[0].length),
  };
}

/** Builds a tagged title, dropping any id prefix the model added itself ("AC2: ..."). */
export function taggedTitle(ref: CriterionRef, summary: string): string {
  const withoutId = parseCriterionTag(summary)
    .title.replace(new RegExp(`^${ref.criterionId}\\s*[:.\\-–—]\\s*`, 'i'), '')
    .trim();
  return `${criterionTag(ref)} ${withoutId || ref.criterionId}`;
}

const TEST_TITLE = /^(test(?:\.\w+)?\(\s*)(['"])((?:\\.|(?!\2)[^\\])*)\2/m;

/**
 * Rewrites the title of the first test(...) call in `code` to its tagged form.
 * Returns undefined when the title is not a plain string literal.
 */
export function tagTestTitle(code: string, ref: CriterionRef): string | undefined {
  const match = TEST_TITLE.exec(code);
  if (!match) return undefined;
  const [whole, call, , raw] = match;
  const summary = raw!.replace(/\\(.)/g, '$1');
  const title = JSON.stringify(taggedTitle(ref, summary));
  return code.slice(0, match.index) + call + title + code.slice(match.index + whole.length);
}
