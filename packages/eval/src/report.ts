import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Entry } from './dataset';
import type { EntryResult } from './run';
import { findingId, type RunScore } from './score';

/** What one run (or a merge of batches) saved: enough to score it again later. */
export interface RunFile {
  flow: string;
  level: string;
  /** YYYY-MM-DD. */
  date: string;
  /** Git SHA of the code under test. */
  sha: string;
  models: { model: string; verifyModel: string };
  results: EntryResult[];
  score: RunScore;
}

/** Findings a person labels for precision: the same seeded pick on every run. */
export const LABEL_SAMPLE = 30;
const SEED = 20261219;

/**
 * Writes `<date>-<flow>-<level>.json` (with `-2`, `-3` when a batch already
 * took the name), a `.md` table of the score and a `.labels.csv` to fill in.
 * Returns the path of the JSON file.
 */
export async function writeReport(dir: string, run: RunFile, entries: Entry[]): Promise<string> {
  await mkdir(dir, { recursive: true });
  const stem = `${run.date}-${run.flow}-${run.level}`;
  let base = path.join(dir, stem);
  for (let n = 2; existsSync(`${base}.json`); n++) base = path.join(dir, `${stem}-${n}`);
  await writeFile(`${base}.json`, `${JSON.stringify(run, null, 2)}\n`);
  await writeFile(`${base}.md`, scoreTable(run));
  await writeFile(`${base}.labels.csv`, labelsCsv(run.results, entries));
  return `${base}.json`;
}

export function scoreTable(
  run: Pick<RunFile, 'flow' | 'level' | 'sha' | 'models' | 'score'>,
): string {
  const s = run.score;
  const pct = (value: number) => `${(value * 100).toFixed(1)}%`;
  const rows: [string, string][] = [
    ['Entries (scored, ran)', `${s.entries} (${s.failed} failed, ${s.unavailable} unavailable)`],
    [
      'Recall, by the judge',
      s.byMeaning
        ? `${pct(s.byMeaning.recall)} (${s.byMeaning.bugsFound}/${s.bugsTotal})`
        : 'not judged',
    ],
    ['Recall, by location only', `${pct(s.recall)} (${s.bugsFound}/${s.bugsTotal})`],
    ['Findings per review', s.findingsPerReview.toFixed(1)],
    [
      'Precision',
      s.precision === undefined ? 'not labelled' : `${pct(s.precision)} (${s.labelled} labelled)`,
    ],
    ['Cost (list price)', `$${s.costUsd.toFixed(2)}`],
    ['Input tokens', String(s.tokens.input)],
    ['Cache read tokens', String(s.tokens.cacheRead)],
    ['Cache creation tokens', String(s.tokens.cacheCreation)],
    ['Output tokens', String(s.tokens.output)],
    ['Median input per review', String(s.tokens.medianInputPerReview)],
    ['Turns per call (median / p90)', `${s.turnsPerCall.median} / ${s.turnsPerCall.p90}`],
    ['Files read by more than one call', String(s.filesReadTwice)],
    ['Median time per review', `${(s.medianMs / 1000).toFixed(1)}s`],
  ];
  const smoke = s.smoke.map(
    (item) => `| ${item.id} | ${item.status} | ${item.bugsFound}/${item.bugsTotal} |`,
  );
  return [
    `# Eval: ${run.flow}, ${run.level}`,
    '',
    `Code: ${run.sha} · models: ${run.models.model} (verify: ${run.models.verifyModel})`,
    '',
    '| Metric | Value |',
    '| --- | --- |',
    ...rows.map(([name, value]) => `| ${name} | ${value} |`),
    ...(smoke.length
      ? [
          '',
          '## Smoke set (not scored)',
          '',
          '| Entry | Status | Bugs found |',
          '| --- | --- | --- |',
          ...smoke,
        ]
      : []),
    '',
  ].join('\n');
}

/** Up to {@link LABEL_SAMPLE} verified findings of scored entries, with an empty `valid` column. */
export function labelsCsv(results: EntryResult[], entries: Entry[]): string {
  const smoke = new Set(entries.filter((entry) => entry.smoke).map((entry) => entry.id));
  const candidates = results
    .filter((result) => !smoke.has(result.id))
    .flatMap((result) =>
      result.findings.flatMap((finding, index) =>
        finding.verified ? [{ id: findingId(result.id, index), ...finding }] : [],
      ),
    )
    .sort((a, b) => a.id.localeCompare(b.id));
  const random = mulberry32(SEED);
  for (let i = candidates.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [candidates[i], candidates[j]] = [candidates[j]!, candidates[i]!];
  }
  const rows = candidates
    .slice(0, LABEL_SAMPLE)
    .map((f) => [f.id, f.path, String(f.line), f.title, ''].map(csvField).join(','));
  return ['finding id,path,line,title,valid', ...rows, ''].join('\n');
}

/** The filled-in `valid` column: yes/y/true/1 or no/n/false/0; other rows are not labelled. */
export function readLabels(csv: string): Map<string, boolean> {
  const labels = new Map<string, boolean>();
  for (const row of parseCsv(csv).slice(1)) {
    const [id, , , , valid = ''] = row;
    const answer = valid.trim().toLowerCase();
    if (!id) continue;
    if (['yes', 'y', 'true', '1'].includes(answer)) labels.set(id, true);
    else if (['no', 'n', 'false', '0'].includes(answer)) labels.set(id, false);
  }
  return labels;
}

export function csvField(value: string): string {
  const flat = value.replace(/\s*\n\s*/g, ' ');
  return /[",]/.test(flat) ? `"${flat.replaceAll('"', '""')}"` : flat;
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const endField = () => {
    row.push(field.replace(/\r$/, ''));
    field = '';
  };
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (quoted && char === '"' && text[i + 1] === '"') {
      field += '"';
      i++;
    } else if (char === '"') {
      quoted = !quoted;
    } else if (!quoted && char === ',') {
      endField();
    } else if (!quoted && char === '\n') {
      endField();
      rows.push(row);
      row = [];
    } else {
      field += char;
    }
  }
  if (field || row.length) {
    endField();
    rows.push(row);
  }
  return rows;
}

/** A small seeded random number generator, so the label sample is the same on every run. */
function mulberry32(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
