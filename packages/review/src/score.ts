import { SEVERITIES, turnedOff } from './findings';
import type { Finding, PostedFinding, Severity } from './findings';

/** A finding that still counts against the PR: new, repeated or carried over from an earlier review. */
export type OpenFinding = Finding & { inline: boolean; commentId?: number; earlier: boolean };

/** An open finding as stored with a review's overview, for the next review to carry. */
export interface StoredOpenFinding {
  path: string;
  line: number;
  severity: Severity;
  kind: string;
  title: string;
  body: string;
  inline: boolean;
}

const sameTitle = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const matches = (old: PostedFinding, finding: { path: string; line: number; title: string }) =>
  old.path === finding.path && (old.line === finding.line || sameTitle(old.title, finding.title));

/**
 * The last review's open findings on `paths` (`stored`; every posted finding
 * when the last review stored none), without kinds the team turned off since.
 */
export function earlierFindings(input: {
  previous: PostedFinding[];
  stored?: StoredOpenFinding[];
  paths: Set<string>;
  suppressedKinds?: string[];
}): OpenFinding[] {
  const known: PostedFinding[] = input.stored
    ? input.stored.map((old) => ({
        ...old,
        commentId: input.previous.find(
          (p) => p.path === old.path && p.line === old.line && sameTitle(p.title, old.title),
        )?.commentId,
      }))
    : input.previous;
  return known.flatMap((old) => {
    if (!old.severity || !input.paths.has(old.path)) return [];
    const kind = (old.kind ?? 'other') as Finding['kind'];
    if (turnedOff({ severity: old.severity, kind }, input.suppressedKinds ?? [])) return [];
    return [
      {
        path: old.path,
        line: old.line,
        severity: old.severity,
        title: old.title,
        body: old.body ?? '',
        kind,
        inline: old.inline ?? false,
        commentId: old.commentId,
        earlier: true,
      },
    ];
  });
}

/**
 * The PR's open findings: this run's fresh and repeated ones, plus `earlier`,
 * the last review's open ones that nothing showed to be fixed. A reviewer that
 * does not mention a bug again has not fixed it, so silence never closes one:
 * only the verifier's word does, or its file leaving the PR.
 */
export function openFindings(input: {
  fresh: Finding[];
  inline: Finding[];
  repeated: Finding[];
  previous: PostedFinding[];
  earlier: OpenFinding[];
}): OpenFinding[] {
  const result: OpenFinding[] = [];
  const add = (finding: OpenFinding) => {
    const dup = result.some(
      (r) => r.path === finding.path && r.line === finding.line && r.title === finding.title,
    );
    if (!dup) result.push(finding);
  };
  for (const finding of input.fresh) {
    add({ ...finding, inline: input.inline.includes(finding), earlier: false });
  }
  for (const finding of input.repeated) {
    const old = input.previous.find((p) => matches(p, finding));
    add({ ...finding, inline: old?.inline ?? false, commentId: old?.commentId, earlier: true });
  }
  for (const old of input.earlier) {
    // Reported again this run, perhaps on another line: listed once, as repeated.
    if (!input.repeated.some((finding) => matches(old, finding))) add(old);
  }
  return result.sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity));
}

/**
 * The PR's score: the lowest review part, capped by open findings (P0 -> 2,
 * P1 -> 3) so an unfixed bug on an unchanged file still blocks a 5.
 */
export function scoreConfidence(
  parts: { confidence: number; reason?: string }[],
  open: OpenFinding[],
): { confidence: number; reason: string } | undefined {
  if (parts.length === 0) return undefined;
  const base = parts.reduce((low, part) => (part.confidence < low.confidence ? part : low));
  const reason = base.reason?.trim() || undefined;
  const p0 = open.filter((f) => f.severity === 'P0');
  const p1 = open.filter((f) => f.severity === 'P1');
  const [cap, group, label] = p0.length
    ? [2, p0, 'P0']
    : p1.length
      ? [3, p1, 'P1']
      : [undefined, [], ''];
  if (cap !== undefined && base.confidence > cap) {
    return {
      confidence: cap,
      reason: `Capped by ${group.length} open ${label}: ${group[0]!.title}`,
    };
  }
  if (open.length === 0 && base.confidence < 5 && !reason) {
    return { confidence: 5, reason: 'No problems found.' };
  }
  return {
    confidence: base.confidence,
    reason: reason ?? (base.confidence < 5 ? 'no reason given' : ''),
  };
}
