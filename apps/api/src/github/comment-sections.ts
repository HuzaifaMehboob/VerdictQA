import { RERUN_LABEL } from '@qa/review';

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
 * The comment after `incoming` replaces its section in `existing` (the
 * current comment body, if there is one). Markers inside `incoming` are
 * dropped, so a section can't forge another.
 */
export function mergeComment(existing: string | undefined, incoming: string): string {
  const section: Section = incoming.includes(REVIEW_SECTION_MARKER) ? 'review' : 'qa';
  const content = incoming
    .replaceAll(COMMENT_MARKER, '')
    .replaceAll(REVIEW_SECTION_MARKER, '')
    .replace(/<!-- verdictqa:(section|end) \w+ -->/g, '')
    .trim();
  const sections = { ...(existing ? sectionsOf(existing) : {}), [section]: content };
  const parts = ORDER.filter((name) => sections[name]).map(
    (name) => `${open(name)}\n${sections[name]}\n${close(name)}`,
  );
  return [COMMENT_MARKER, ...parts].join('\n\n');
}

const TICKED_RERUN = new RegExp(`^(\\s*[-*] )\\[[xX]\\]( ${RERUN_LABEL}\\b)`, 'm');

/**
 * The comment with its ticked "Re-run the review" box unticked, so it can be
 * used again; undefined when the box isn't ticked. Used when a re-run found
 * nothing new and so leaves the rest of the comment as it is.
 */
export function untickRerun(body: string): string | undefined {
  return TICKED_RERUN.test(body) ? body.replace(TICKED_RERUN, '$1[ ]$2') : undefined;
}
