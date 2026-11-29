'use client';

import { useMutation, useQuery } from '@tanstack/react-query';
import { ArrowLeft, ExternalLink, RotateCcw, Wrench } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { Highlight, themes } from 'prism-react-renderer';
import { formatCost, formatDate, ResultIcon, RunOutcome } from '@/components/run-status';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { getRun, rerun, type RunDetail, type RunResult } from '@/lib/api';

/**
 * One run (QA-24): ✓/✗/⚠ per criterion with the triage reason, screenshots and
 * the generated test, plus usage per step, links to the PR and ticket, and Re-run.
 */
export default function RunPage() {
  const id = Number(useParams<{ id: string }>().id);
  const run = useQuery({
    queryKey: ['run', id],
    queryFn: () => getRun(id),
    refetchInterval: (query) => (query.state.data?.status === 'running' ? 5000 : false),
  });
  const again = useMutation({ mutationFn: () => rerun(id) });

  return (
    <div className="max-w-5xl space-y-6">
      <Link
        href="/runs"
        className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline"
      >
        <ArrowLeft className="size-4" aria-hidden /> All runs
      </Link>

      {run.isPending && <Skeleton className="h-24 w-full" />}
      {run.isError && run.error.name !== 'UnauthorizedError' && (
        <p role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">
          Could not load run {id}: {run.error.message}
        </p>
      )}

      {run.data && (
        <>
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1">
              <h1 className="text-2xl font-semibold">
                {run.data.ticket} · PR #{run.data.pr}
              </h1>
              <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
                <RunOutcome run={run.data} />
                {run.data.total != null && (
                  <span>
                    {run.data.passed}/{run.data.total} criteria passed
                  </span>
                )}
                <span>{run.data.repo}</span>
                <span>commit {run.data.sha.slice(0, 7)}</span>
                <span>{formatDate(run.data.startedAt)}</span>
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button asChild variant="outline" size="sm">
                <a href={run.data.prUrl} target="_blank" rel="noreferrer">
                  Pull request <ExternalLink className="size-4" aria-hidden />
                </a>
              </Button>
              <Button asChild variant="outline" size="sm">
                <a href={run.data.ticketUrl} target="_blank" rel="noreferrer">
                  Jira ticket <ExternalLink className="size-4" aria-hidden />
                </a>
              </Button>
              <Button
                size="sm"
                disabled={again.isPending || run.data.status === 'running'}
                onClick={() => again.mutate()}
              >
                <RotateCcw className="size-4" aria-hidden /> Re-run
              </Button>
            </div>
          </div>

          {again.isSuccess && (
            <p role="status" className="rounded-md bg-muted p-3 text-sm">
              Queued again as job {again.data.jobId}. The new run appears under{' '}
              <Link href="/runs" className="underline">
                Runs
              </Link>{' '}
              once the worker picks it up.
            </p>
          )}
          {again.isError && (
            <p role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">
              Could not re-run: {again.error.message}
            </p>
          )}
          {run.data.error && (
            <p role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">
              The run crashed: {run.data.error}
            </p>
          )}

          <section className="space-y-3">
            <h2 className="text-lg font-semibold">Criteria</h2>
            {run.data.results.length === 0 && (
              <p className="text-sm text-muted-foreground">No results yet.</p>
            )}
            {run.data.results.map((result, index) => (
              <Criterion key={result.criterionId ?? index} result={result} />
            ))}
          </section>

          <Usage run={run.data} />
        </>
      )}
    </div>
  );
}

function Criterion({ result }: { result: RunResult }) {
  return (
    <details className="group rounded-lg border" open={result.status !== 'pass'}>
      <summary className="flex cursor-pointer list-none items-start gap-3 p-4">
        <ResultIcon result={result} />
        <div className="flex-1 space-y-1">
          <p className="font-medium">
            {result.criterionId && (
              <span className="mr-2 text-muted-foreground">{result.criterionId}</span>
            )}
            {result.text}
          </p>
          {result.reason && <p className="text-sm text-muted-foreground">{result.reason}</p>}
        </div>
        <span className="flex items-center gap-2 text-xs text-muted-foreground">
          {result.repaired && (
            <span className="inline-flex items-center gap-1" title="The test was repaired">
              <Wrench className="size-3.5" aria-hidden /> repaired
            </span>
          )}
          {(result.durationMs / 1000).toFixed(1)}s
        </span>
      </summary>

      <div className="space-y-4 border-t p-4">
        {result.screenshots.some((s) => s.url) && (
          <div className="flex flex-wrap gap-3">
            {result.screenshots.map(
              (shot) =>
                shot.url && (
                  <a key={shot.path} href={`/api${shot.url}`} target="_blank" rel="noreferrer">
                    <img
                      src={`/api${shot.url}`}
                      alt={`Screenshot for ${result.criterionId ?? result.text}`}
                      className="max-h-64 rounded-md border"
                    />
                  </a>
                ),
            )}
          </div>
        )}
        {result.code ? (
          <TestCode code={result.code} />
        ) : (
          <p className="text-sm text-muted-foreground">The test code was not recorded.</p>
        )}
      </div>
    </details>
  );
}

function TestCode({ code }: { code: string }) {
  return (
    <Highlight code={code} language="tsx" theme={themes.github}>
      {({ className, style, tokens, getLineProps, getTokenProps }) => (
        <pre className={`${className} overflow-x-auto rounded-md border p-3 text-xs`} style={style}>
          {tokens.map((line, i) => (
            <div key={i} {...getLineProps({ line })}>
              {line.map((token, key) => (
                <span key={key} {...getTokenProps({ token })} />
              ))}
            </div>
          ))}
        </pre>
      )}
    </Highlight>
  );
}

/** Model calls, tokens and cost for each step (parse, plan, repair, …) and in total. */
function Usage({ run }: { run: RunDetail }) {
  const steps = Object.entries(run.usageByStep ?? {});
  if (!run.usage && steps.length === 0) return null;
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">Usage</h2>
      <div className="rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Step</TableHead>
              <TableHead className="text-right">Model calls</TableHead>
              <TableHead className="text-right">Tokens</TableHead>
              <TableHead className="text-right">Cost</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {steps.map(([step, usage]) => (
              <TableRow key={step}>
                <TableCell className="capitalize">{step}</TableCell>
                <TableCell className="text-right tabular-nums">{usage.calls}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {usage.tokens.toLocaleString()}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatCost(usage.costUsd)}
                </TableCell>
              </TableRow>
            ))}
            {run.usage && (
              <TableRow className="font-medium">
                <TableCell>Total</TableCell>
                <TableCell className="text-right tabular-nums">{run.usage.calls}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {run.usage.tokens?.toLocaleString() ?? '–'}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatCost(run.usage.costUsd)}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
    </section>
  );
}
