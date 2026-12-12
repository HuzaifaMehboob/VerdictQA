import type { Level } from '@qa/shared/settings';
import { neutralize } from './format';

/** Where a review is, shown at the top of VerdictQA's review section. */
export type ReviewStatus =
  | { state: 'queued'; sha: string }
  | { state: 'running'; sha: string; step: string }
  | { state: 'reviewed'; sha: string }
  | { state: 'unchanged'; sha: string }
  | { state: 'skipped'; reason: string }
  | { state: 'retrying'; attempt: number; of: number; error: string }
  | { state: 'failed'; attempts: number; error: string };

export const STATUS_START = '<!-- verdictqa:status -->';
export const STATUS_END = '<!-- verdictqa:status-end -->';

/** A finished status: the review is not going to change until someone asks again. */
export function isTerminal(status: ReviewStatus): boolean {
  return status.state !== 'queued' && status.state !== 'running' && status.state !== 'retrying';
}

/** Free text on one line: whitespace runs (multi-line messages) become one space. */
const oneLine = (text: string) => neutralize(text).replace(/\s+/g, ' ').trim();

/** The one line of text for a status. */
export function statusLine(status: ReviewStatus): string {
  switch (status.state) {
    case 'queued':
      return `⏳ **Queued** · commit \`${status.sha.slice(0, 7)}\``;
    case 'running':
      return `🔄 **Reviewing** commit \`${status.sha.slice(0, 7)}\` · ${oneLine(status.step)}`;
    case 'reviewed':
      return `✅ **Reviewed** commit \`${status.sha.slice(0, 7)}\``;
    case 'unchanged':
      return `✅ **No new changes** since the last review (commit \`${status.sha.slice(0, 7)}\`)`;
    case 'skipped':
      return `⏭️ **Skipped**: ${oneLine(status.reason)}`;
    case 'retrying':
      return `🔁 **Retrying** (attempt ${status.attempt} of ${status.of}): ${oneLine(status.error)}`;
    case 'failed':
      return `⚠️ **Failed** after ${status.attempts} attempts: ${oneLine(status.error)}`;
  }
}

/** The status line between its two markers. */
export function statusRegion(status: ReviewStatus): string {
  return `${STATUS_START}\n${statusLine(status)}\n${STATUS_END}`;
}

/** The re-run boxes, in order: the plain one, then one per level. */
export const ACTION_LABELS = [
  'Re-run the review',
  'Re-run at Low level',
  'Re-run at Medium level',
  'Re-run at High level',
] as const;

const ACTION_LEVELS: (Level | undefined)[] = [undefined, 'low', 'medium', 'high'];

const ACTIONS_TITLE = '**Actions**';

/** Small hints after the level boxes; the plain re-run is bold as the main action. */
const ACTION_HINTS = ['', 'lightest', 'balanced', 'most thorough'];

/** The Actions heading and the four unticked boxes. */
export function actionsBlock(): string {
  return [
    `${ACTIONS_TITLE} <sub>· tick a box to run it</sub>`,
    ...ACTION_LABELS.map((label, i) =>
      i === 0 ? `- [ ] **${label}**` : `- [ ] ${label} <sub>· ${ACTION_HINTS[i]}</sub>`,
    ),
  ].join('\n');
}

/** A ticked box, bold or plain (comments posted before the restyle are plain). */
const tickedBox = (label: string) =>
  new RegExp(`^(\\s*[-*] )\\[[xX]\\]( (?:\\*\\*)?${label}\\b)`, 'm');

/**
 * The first action box that was unticked in `before` and is ticked in `after`:
 * `{}` for a plain re-run, `{ level }` for a level box; undefined when none was ticked.
 */
export function tickedAction(before: string, after: string): { level?: Level } | undefined {
  for (const [index, label] of ACTION_LABELS.entries()) {
    const ticked = tickedBox(label);
    if (ticked.test(after) && !ticked.test(before)) {
      const level = ACTION_LEVELS[index];
      return level === undefined ? {} : { level };
    }
  }
  return undefined;
}

/** The body with every ticked action box unticked. */
export function untickActions(body: string): string {
  let result = body;
  for (const label of ACTION_LABELS) {
    result = result.replace(new RegExp(tickedBox(label).source, 'gm'), '$1[ ]$2');
  }
  return result;
}

/** The single "Re-run the review" box of the previous release. */
const LEGACY_BOX = /^\s*[-*] \[[ xX]\] Re-run the review\s*$/m;

const STATUS_REGION = new RegExp(`${STATUS_START}[\\s\\S]*?${STATUS_END}`);

/**
 * The section with its status region rewritten (or added at the top), the
 * results between kept, and the Actions at the end. A finished status also
 * unticks the boxes so they can be used again.
 */
export function replaceStatus(sectionBody: string, status: ReviewStatus): string {
  const region = statusRegion(status);
  let body = STATUS_REGION.test(sectionBody)
    ? sectionBody.replace(STATUS_REGION, () => region)
    : `${region}\n\n${sectionBody}`;
  if (isTerminal(status)) body = untickActions(body);
  if (!body.includes(ACTIONS_TITLE)) {
    body = body.replace(LEGACY_BOX, '');
    body = `${body.trimEnd()}\n\n${actionsBlock()}`;
  }
  return body;
}
