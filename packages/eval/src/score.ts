import type { Bug, Entry } from './dataset';
import type { EntryResult, EvalFinding } from './run';

/** How far (in lines) a finding may sit from a bug's range and still count as finding it. */
export const LINE_SLACK = 5;

export interface RunScore {
  /** Scored entries that ran (ok or failed); unavailable and smoke entries are left out. */
  entries: number;
  unavailable: number;
  /** Reviews that failed: their bugs count as missed, their tokens as spent. */
  failed: number;
  recall: number;
  bugsFound: number;
  bugsTotal: number;
  /** Bugs a finding really describes, by the judge; missing until every review was judged. */
  byMeaning?: { bugsFound: number; recall: number };
  /** Verified findings per ok review: more of them for the same recall means more noise. */
  findingsPerReview: number;
  costUsd: number;
  /** Labelled valid / labelled; missing when nothing is labelled. */
  precision?: number;
  labelled: number;
  tokens: {
    input: number;
    cacheRead: number;
    cacheCreation: number;
    output: number;
    /** Per ok review: every input token, cached or not. */
    medianInputPerReview: number;
  };
  turnsPerCall: { median: number; p90: number };
  /** Paths read by more than one call of the same entry, summed over entries. */
  filesReadTwice: number;
  medianMs: number;
  /** This repo's own test PRs: reported on their own, never in the numbers above. */
  smoke: { id: string; status: EntryResult['status']; bugsFound: number; bugsTotal: number }[];
}

export type RunSpread = Omit<RunScore, 'smoke'>;

/** Whether the judge has read this review; one with nothing to report needs no judge. */
export const isJudged = ({ judged, status, findings }: EntryResult) =>
  judged !== undefined || status === 'failed' || !findings.some((finding) => finding.verified);

/** The id a finding is labelled by: its entry and its place in the entry's findings. */
export const findingId = (entryId: string, index: number) => `${entryId}#${index}`;

export function bugFound(bug: Bug, findings: EvalFinding[]): boolean {
  return findings.some(
    (finding) =>
      finding.verified &&
      finding.path === bug.path &&
      finding.line >= bug.start - LINE_SLACK &&
      finding.line <= bug.end + LINE_SLACK,
  );
}

export function scoreRun(
  results: EntryResult[],
  entries: Entry[],
  labels: Map<string, boolean>,
): RunScore {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const pairs = results.flatMap((result) => {
    const entry = byId.get(result.id);
    return entry ? [{ result, entry }] : [];
  });
  const scored = pairs.filter(({ entry }) => !entry.smoke);
  const ran = scored.filter(({ result }) => result.status !== 'unavailable');
  const ok = ran.filter(({ result }) => result.status === 'ok');

  const found = (entry: Entry, result: EntryResult) =>
    entry.bugs.filter((bug) => bugFound(bug, result.findings)).length;
  const bugsTotal = sum(ran.map(({ entry }) => entry.bugs.length));
  const bugsFound = sum(ran.map(({ entry, result }) => found(entry, result)));

  const meant = sum(
    ran.map(({ result }) => (result.judged ?? []).filter((index) => index !== null).length),
  );

  const verdicts = ran.flatMap(({ result }) =>
    result.findings.flatMap((_, index) => {
      const valid = labels.get(findingId(result.id, index));
      return valid === undefined ? [] : [valid];
    }),
  );
  const calls = ran.flatMap(({ result }) => result.calls);
  const tokensOf = (key: 'input' | 'cacheRead' | 'cacheCreation' | 'output') =>
    sum(calls.map((call) => call.tokens[key]));

  return {
    entries: ran.length,
    unavailable: scored.length - ran.length,
    failed: ran.length - ok.length,
    recall: bugsTotal ? bugsFound / bugsTotal : 0,
    bugsFound,
    bugsTotal,
    ...(ran.length > 0 &&
      ran.every(({ result }) => isJudged(result)) && {
        byMeaning: { bugsFound: meant, recall: bugsTotal ? meant / bugsTotal : 0 },
      }),
    findingsPerReview: ok.length
      ? sum(ok.map(({ result }) => result.findings.filter((f) => f.verified).length)) / ok.length
      : 0,
    costUsd: sum(calls.map((call) => call.costUsd ?? 0)),
    ...(verdicts.length > 0 && {
      precision: verdicts.filter(Boolean).length / verdicts.length,
    }),
    labelled: verdicts.length,
    tokens: {
      input: tokensOf('input'),
      cacheRead: tokensOf('cacheRead'),
      cacheCreation: tokensOf('cacheCreation'),
      output: tokensOf('output'),
      medianInputPerReview: median(
        ok.map(({ result }) =>
          sum(
            result.calls.map((c) => c.tokens.input + c.tokens.cacheRead + c.tokens.cacheCreation),
          ),
        ),
      ),
    },
    turnsPerCall: turnsOf(ok.flatMap(({ result }) => result.calls)),
    filesReadTwice: sum(ran.map(({ result }) => readTwice(result))),
    medianMs: median(ok.map(({ result }) => result.ms)),
    smoke: pairs
      .filter(({ entry }) => entry.smoke)
      .map(({ entry, result }) => ({
        id: entry.id,
        status: result.status,
        bugsFound: found(entry, result),
        bugsTotal: entry.bugs.length,
      })),
  };
}

/** The absolute difference of each metric: between two runs of the same entries, the noise floor. */
export function compareRuns(a: RunScore, b: RunScore): RunSpread {
  const diff = (x: number, y: number) => Math.abs(x - y);
  return {
    entries: diff(a.entries, b.entries),
    unavailable: diff(a.unavailable, b.unavailable),
    failed: diff(a.failed, b.failed),
    recall: diff(a.recall, b.recall),
    bugsFound: diff(a.bugsFound, b.bugsFound),
    bugsTotal: diff(a.bugsTotal, b.bugsTotal),
    ...(a.byMeaning &&
      b.byMeaning && {
        byMeaning: {
          bugsFound: diff(a.byMeaning.bugsFound, b.byMeaning.bugsFound),
          recall: diff(a.byMeaning.recall, b.byMeaning.recall),
        },
      }),
    findingsPerReview: diff(a.findingsPerReview, b.findingsPerReview),
    costUsd: diff(a.costUsd, b.costUsd),
    ...(a.precision !== undefined &&
      b.precision !== undefined && { precision: diff(a.precision, b.precision) }),
    labelled: diff(a.labelled, b.labelled),
    tokens: {
      input: diff(a.tokens.input, b.tokens.input),
      cacheRead: diff(a.tokens.cacheRead, b.tokens.cacheRead),
      cacheCreation: diff(a.tokens.cacheCreation, b.tokens.cacheCreation),
      output: diff(a.tokens.output, b.tokens.output),
      medianInputPerReview: diff(a.tokens.medianInputPerReview, b.tokens.medianInputPerReview),
    },
    turnsPerCall: {
      median: diff(a.turnsPerCall.median, b.turnsPerCall.median),
      p90: diff(a.turnsPerCall.p90, b.turnsPerCall.p90),
    },
    filesReadTwice: diff(a.filesReadTwice, b.filesReadTwice),
    medianMs: diff(a.medianMs, b.medianMs),
  };
}

/** Paths that more than one call of the entry read (a path read twice by one call does not count). */
function readTwice(result: EntryResult): number {
  const callsPerPath = new Map<string, number>();
  for (const call of result.calls) {
    for (const path of new Set(call.reads)) {
      callsPerPath.set(path, (callsPerPath.get(path) ?? 0) + 1);
    }
  }
  return [...callsPerPath.values()].filter((count) => count > 1).length;
}

function turnsOf(calls: EntryResult['calls']): RunScore['turnsPerCall'] {
  const turns = calls.flatMap((call) => (call.turns === undefined ? [] : [call.turns]));
  const sorted = [...turns].sort((x, y) => x - y);
  // Nearest rank: the smallest value with at least 90% of the calls at or below it.
  const p90 = sorted[Math.ceil(sorted.length * 0.9) - 1] ?? 0;
  return { median: median(turns), p90 };
}

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((x, y) => x - y);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}
