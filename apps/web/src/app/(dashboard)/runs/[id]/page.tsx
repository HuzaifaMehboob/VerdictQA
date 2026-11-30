'use client';

import { useMutation, useQuery } from '@tanstack/react-query';
import { ArrowLeft, ChevronDown, ExternalLink, RotateCcw, Wrench } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { Highlight, themes } from 'prism-react-renderer';
import type { ReactNode } from 'react';
import { ErrorMessage, PageBody } from '@/components/page';
import { ResultIcon, RunOutcome } from '@/components/run-status';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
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
import { useCredits } from '@/lib/credits';
import { formatDate, formatNumber } from '@/lib/format';
import { useDark } from '@/lib/use-dark';

/**
 * One run: ✓/✗/⚠ per criterion with the triage reason, screenshots and the
 * generated test, plus usage per step, links to the PR and ticket, and Re-run.
 */
export default function RunPage() {
  const id = Number(useParams<{ id: string }>().id);
  const run = useQuery({
    queryKey: ['run', id],
    queryFn: () => getRun(id),
    refetchInterval: (query) => (query.state.data?.status === 'running' ? 5000 : false),
  });
  const again = useMutation({ mutationFn: () => rerun(id) });
  const credits = useCredits();
  const data = run.data;

  return (
    <PageBody>
      <Button asChild variant="ghost" size="sm" className="-ml-2 w-fit text-muted-foreground">
        <Link href="/runs">
          <ArrowLeft aria-hidden /> All test runs
        </Link>
      </Button>

      {run.isPending && <Skeleton className="h-32 w-full rounded-xl" />}
      {run.isError && run.error.name !== 'UnauthorizedError' && (
        <ErrorMessage>
          Could not load run {id}: {run.error.message}
        </ErrorMessage>
      )}

      {data && (
        <>
          <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
            <div className="min-w-0 space-y-2">
              <div className="flex flex-wrap items-center gap-3">
                <h1 className="text-2xl font-semibold tracking-tight">
                  {data.ticket} <span className="text-muted-foreground">· PR #{data.pr}</span>
                </h1>
                <RunOutcome run={data} />
              </div>
              <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
                <span className="truncate">{data.repo}</span>
                <span aria-hidden>·</span>
                <code className="text-xs">{data.sha.slice(0, 7)}</code>
                <span aria-hidden>·</span>
                <span>{formatDate(data.startedAt)}</span>
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button asChild variant="outline" size="sm">
                <a href={data.prUrl} target="_blank" rel="noreferrer">
                  Pull request <ExternalLink aria-hidden />
                </a>
              </Button>
              <Button asChild variant="outline" size="sm">
                <a href={data.ticketUrl} target="_blank" rel="noreferrer">
                  Jira ticket <ExternalLink aria-hidden />
                </a>
              </Button>
              <Button
                size="sm"
                disabled={again.isPending || data.status === 'running'}
                onClick={() => again.mutate()}
              >
                <RotateCcw aria-hidden /> Re-run
              </Button>
            </div>
          </div>

          {again.isSuccess && (
            <p role="status" className="rounded-lg border bg-muted/50 p-3 text-sm">
              Queued again as job {again.data.jobId}. The new run shows under{' '}
              <Link href="/runs" className="font-medium underline">
                Test runs
              </Link>{' '}
              once the worker picks it up.
            </p>
          )}
          {again.isError && <ErrorMessage>Could not re-run: {again.error.message}</ErrorMessage>}
          {data.error && <ErrorMessage>The run crashed: {data.error}</ErrorMessage>}

          <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border bg-border lg:grid-cols-4">
            <Summary label="Criteria passed">
              {data.total == null ? '–' : `${data.passed} of ${data.total}`}
            </Summary>
            <Summary label="Model calls">
              {data.usage ? formatNumber(data.usage.calls) : '–'}
            </Summary>
            <Summary label="Tokens">
              {data.usage?.tokens == null ? '–' : formatNumber(data.usage.tokens)}
            </Summary>
            <Summary label="Credits used">{credits.format(data.usage?.costUsd)}</Summary>
          </dl>

          <section className="grid gap-3" aria-labelledby="criteria-h">
            <h2 id="criteria-h" className="text-lg font-semibold">
              Acceptance criteria
            </h2>
            {data.results.length === 0 && (
              <p className="text-sm text-muted-foreground">No results yet.</p>
            )}
            {data.results.map((result, index) => (
              <Criterion key={result.criterionId ?? index} result={result} />
            ))}
          </section>

          <Usage run={data} />
        </>
      )}
    </PageBody>
  );
}

function Summary({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="bg-card p-4">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-xl font-semibold tabular-nums">{children}</dd>
    </div>
  );
}

function Criterion({ result }: { result: RunResult }) {
  return (
    <details
      className="group overflow-hidden rounded-xl border bg-card shadow-xs"
      open={result.status !== 'pass'}
    >
      <summary className="flex cursor-pointer list-none items-start gap-3 p-4 outline-none hover:bg-muted/40 focus-visible:bg-muted/40 [&::-webkit-details-marker]:hidden">
        <ResultIcon result={result} />
        <div className="min-w-0 flex-1 space-y-1">
          <p className="font-medium">
            {result.criterionId && (
              <span className="mr-2 font-mono text-xs text-muted-foreground">
                {result.criterionId}
              </span>
            )}
            {result.text}
          </p>
          {result.reason && <p className="text-sm text-muted-foreground">{result.reason}</p>}
        </div>
        <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground tabular-nums">
          {result.repaired && (
            <Badge variant="outline">
              <Wrench aria-hidden /> Repaired
            </Badge>
          )}
          {(result.durationMs / 1000).toFixed(1)}s
          <ChevronDown className="size-4 transition-transform group-open:rotate-180" aria-hidden />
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
                      className="max-h-64 max-w-full rounded-md border"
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
  const dark = useDark();
  return (
    <Highlight code={code} language="tsx" theme={dark ? themes.vsDark : themes.github}>
      {({ className, style, tokens, getLineProps, getTokenProps }) => (
        <pre
          className={`${className} overflow-x-auto rounded-lg border p-4 font-mono text-xs leading-relaxed`}
          style={style}
        >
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

/** Model calls, tokens and credits for each step (parse, plan, repair, …) and in total. */
function Usage({ run }: { run: RunDetail }) {
  const credits = useCredits();
  const steps = Object.entries(run.usageByStep ?? {});
  if (!run.usage && steps.length === 0) return null;
  return (
    <Card className="gap-0 py-0">
      <CardHeader className="py-4">
        <CardTitle>Usage by step</CardTitle>
      </CardHeader>
      <CardContent className="border-t px-0">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="pl-5">Step</TableHead>
              <TableHead className="text-right">Model calls</TableHead>
              <TableHead className="text-right">Tokens</TableHead>
              <TableHead className="pr-5 text-right">Credits</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {steps.map(([step, usage]) => (
              <TableRow key={step}>
                <TableCell className="pl-5 capitalize">{step}</TableCell>
                <TableCell className="text-right tabular-nums">{usage.calls}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatNumber(usage.tokens)}
                </TableCell>
                <TableCell className="pr-5 text-right tabular-nums">
                  {credits.format(usage.costUsd)}
                </TableCell>
              </TableRow>
            ))}
            {run.usage && (
              <TableRow className="bg-muted/40 font-medium hover:bg-muted/40">
                <TableCell className="pl-5">Total</TableCell>
                <TableCell className="text-right tabular-nums">{run.usage.calls}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {run.usage.tokens == null ? '–' : formatNumber(run.usage.tokens)}
                </TableCell>
                <TableCell className="pr-5 text-right tabular-nums">
                  {credits.format(run.usage.costUsd)}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
