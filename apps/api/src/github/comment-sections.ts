import { replaceStatus, STATUS_END, STATUS_START, type ReviewStatus } from '@qa/review';

/**
 * VerdictQA's one PR comment (week 16) holds two sections, the QA results and
 * the code review summary. Each flow replaces only its own section, so the
 * comment always shows the latest of both.
 */

export const COMMENT_MARKER = '<!-- verdictqa:results -->';
/** Put at the top of a body to place it in the code review section (otherwise it is QA). */
export const REVIEW_SECTION_MARKER = '<!-- verdictqa:review-section -->';

type Section = 'qa' | 'review';
const ORDER: Section[] = ['qa', 'review'];

const open = (section: Section) => `<!-- verdictqa:section ${section} -->`;
const close = (section: Section) => `<!-- verdictqa:end ${section} -->`;

function sectionsOf(body: string): Partial<Record<Section, string>> {
  const found: Partial<Record<Section, string>> = {};
  let any = false;
  for (const section of ORDER) {
    const start = body.indexOf(open(section));
    const end = body.indexOf(close(section));
    if (start !== -1 && end > start) {
      found[section] = body.slice(start + open(section).length, end).trim();
      any = true;
    }
  }
  // A comment from before week 16 is all QA.
  if (!any) {
    const legacy = body.replace(COMMENT_MARKER, '').trim();
    if (legacy) found.qa = legacy;
  }
  return found;
}

/**
 * The text with only its first complete status region kept (our own, at the
 * top); every other status marker is dropped so text can't forge a second one.
 */
function onlyFirstStatusRegion(text: string): string {
  const start = text.indexOf(STATUS_START);
  const end = start === -1 ? -1 : text.indexOf(STATUS_END, start + STATUS_START.length);
  const strip = (part: string) => part.replaceAll(STATUS_START, '').replaceAll(STATUS_END, '');
  if (end === -1) return strip(text);
  const keep = end + STATUS_END.length;
  return strip(text.slice(0, start)) + text.slice(start, keep) + strip(text.slice(keep));
}

/**
 * The comment after `incoming` replaces its section in `existing` (the
 * current comment body, if there is one). Markers inside `incoming` are
 * dropped, so a section can't forge another.
 */
export function mergeComment(existing: string | undefined, incoming: string): string {
  const section: Section = incoming.includes(REVIEW_SECTION_MARKER) ? 'review' : 'qa';
  const content = onlyFirstStatusRegion(
    incoming
      .replaceAll(COMMENT_MARKER, '')
      .replaceAll(REVIEW_SECTION_MARKER, '')
      .replace(/<!-- verdictqa:(section|end) \w+ -->/g, ''),
  ).trim();
  const sections = { ...(existing ? sectionsOf(existing) : {}), [section]: content };
  const parts = ORDER.filter((name) => sections[name]).map(
    (name) => `${open(name)}\n${sections[name]}\n${close(name)}`,
  );
  return [COMMENT_MARKER, ...parts].join('\n\n');
}

/**
 * The whole comment after its status is set: the review section's results and
 * the QA section are kept, only the status region (and, for a finished status,
 * the ticked boxes) change. Without a comment, it holds the status and Actions only.
 */
export function withReviewStatus(existing: string | undefined, status: ReviewStatus): string {
  const results = (existing ? sectionsOf(existing).review : undefined) ?? '';
  return mergeComment(existing, `${REVIEW_SECTION_MARKER}\n${replaceStatus(results, status)}`);
}
