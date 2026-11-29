'use client';

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { formatCost, formatDate, RunOutcome } from '@/components/run-status';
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
import { getRepos, getRuns } from '@/lib/api';

const RESULTS = [
  { value: '', label: 'Any result' },
  { value: 'passed', label: 'Passed' },
  { value: 'real_bug', label: 'Real bug' },
  { value: 'attention', label: 'Needs attention' },
  { value: 'running', label: 'Running' },
  { value: 'crashed', label: 'Crashed' },
];

const field = 'h-9 rounded-md border bg-background px-3 text-sm';

export default function RunsPage() {
  // useSearchParams needs a Suspense boundary for the static build.
  return (
    <Suspense>
      <Runs />
    </Suspense>
  );
}

/**
 * The runs list (QA-23): newest first, filtered by repo, ticket and result.
 * Filters live in the URL so the back button from a run keeps them.
 */
function Runs() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const filters = {
    repo: params.get('repo') ?? '',
    ticket: params.get('ticket') ?? '',
    result: params.get('result') ?? '',
    page: Number(params.get('page') ?? 1),
  };

  const setFilter = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    if (key !== 'page') next.delete('page');
    router.replace(`${pathname}?${next}`);
  };

  const repos = useQuery({ queryKey: ['repos'], queryFn: getRepos });
  const runs = useQuery({
    queryKey: ['runs', filters],
    queryFn: () => getRuns(filters),
    placeholderData: keepPreviousData,
    // Keep running runs fresh without a manual reload.
    refetchInterval: (query) =>
      query.state.data?.runs.some((r) => r.status === 'running') ? 5000 : false,
  });

  const pages = runs.data ? Math.max(1, Math.ceil(runs.data.total / runs.data.pageSize)) : 1;

  return (
    <div className="max-w-6xl space-y-6">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold">Runs</h1>
        <p className="text-sm text-muted-foreground">
          Every test run of a PR, newest first. Open one to see each criterion.
        </p>
      </div>

      <div className="flex flex-wrap gap-3">
        <select
          aria-label="Repository"
          className={field}
          value={filters.repo}
          onChange={(e) => setFilter('repo', e.target.value)}
        >
          <option value="">All repos</option>
          {repos.data?.repos.map((r) => (
            <option key={r.fullName} value={r.fullName}>
              {r.fullName}
            </option>
          ))}
        </select>
        <input
          aria-label="Ticket"
          placeholder="Ticket, e.g. PD-2"
          className={`${field} w-44`}
          defaultValue={filters.ticket}
          onKeyDown={(e) => e.key === 'Enter' && setFilter('ticket', e.currentTarget.value.trim())}
          onBlur={(e) => setFilter('ticket', e.currentTarget.value.trim())}
        />
        <select
          aria-label="Result"
          className={field}
          value={filters.result}
          onChange={(e) => setFilter('result', e.target.value)}
        >
          {RESULTS.map((r) => (
            <option key={r.value} value={r.value}>
              {r.label}
            </option>
          ))}
        </select>
      </div>

      {runs.isError && runs.error.name !== 'UnauthorizedError' && (
        <p role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">
          Could not load runs: {runs.error.message}
        </p>
      )}

      <div className="rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Result</TableHead>
              <TableHead>Ticket</TableHead>
              <TableHead>Repository</TableHead>
              <TableHead>PR</TableHead>
              <TableHead className="text-right">Passed</TableHead>
              <TableHead className="text-right">Cost</TableHead>
              <TableHead>Started</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {runs.isPending &&
              [0, 1, 2].map((row) => (
                <TableRow key={row}>
                  <TableCell colSpan={7}>
                    <Skeleton className="h-4 w-full" />
                  </TableCell>
                </TableRow>
              ))}

            {runs.data?.runs.length === 0 && (
              <TableRow>
                <TableCell colSpan={7} className="py-10 text-center text-sm text-muted-foreground">
                  No runs match. Label a PR <code>ready-for-qa</code> on a switched-on repo to start
                  one.
                </TableCell>
              </TableRow>
            )}

            {runs.data?.runs.map((run) => (
              <TableRow
                key={run.id}
                className="cursor-pointer"
                onClick={() => router.push(`/runs/${run.id}`)}
              >
                <TableCell>
                  <RunOutcome run={run} />
                </TableCell>
                <TableCell className="font-medium">
                  {/* A real link too, for keyboard users and opening in a new tab. */}
                  <Link href={`/runs/${run.id}`} onClick={(e) => e.stopPropagation()}>
                    {run.ticket}
                  </Link>
                </TableCell>
                <TableCell className="text-muted-foreground">{run.repo}</TableCell>
                <TableCell className="text-muted-foreground">#{run.pr}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {run.total == null ? '–' : `${run.passed}/${run.total}`}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatCost(run.usage?.costUsd)}
                </TableCell>
                <TableCell className="text-muted-foreground">{formatDate(run.startedAt)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      {runs.data && pages > 1 && (
        <div className="flex items-center justify-end gap-3 text-sm">
          <span className="text-muted-foreground">
            Page {filters.page} of {pages}
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={filters.page <= 1}
            onClick={() => setFilter('page', String(filters.page - 1))}
          >
            Previous
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={filters.page >= pages}
            onClick={() => setFilter('page', String(filters.page + 1))}
          >
            Next
          </Button>
        </div>
      )}
    </div>
  );
}
