'use client';

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { FlaskConical, Search } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import {
  EmptyState,
  ErrorMessage,
  PageBody,
  PageHeader,
  Pagination,
  RepoSelect,
  Toolbar,
} from '@/components/page';
import { RunOutcome } from '@/components/run-status';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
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
import { useCredits } from '@/lib/credits';
import { formatDate } from '@/lib/format';

const ANY = 'any';
const RESULTS = [
  { value: ANY, label: 'Any result' },
  { value: 'passed', label: 'Passed' },
  { value: 'real_bug', label: 'Real bug' },
  { value: 'attention', label: 'Needs attention' },
  { value: 'running', label: 'Running' },
  { value: 'crashed', label: 'Crashed' },
];

export default function RunsPage() {
  // useSearchParams needs a Suspense boundary for the static build.
  return (
    <Suspense>
      <Runs />
    </Suspense>
  );
}

/**
 * Every test run, newest first, filtered by repo, ticket and result. Filters
 * live in the URL so the back button from a run keeps them.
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

  const credits = useCredits();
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
    <PageBody>
      <PageHeader
        title="Test runs"
        description="Every test of a PR against its Jira acceptance criteria, newest first. Open one to see each criterion, its screenshots and the generated test."
      />

      <Toolbar>
        <RepoSelect
          repos={repos.data?.repos}
          value={filters.repo}
          onChange={(repo) => setFilter('repo', repo)}
          allLabel="All repositories"
          className="w-full"
        />
        <div className="relative w-full sm:w-52">
          <Search
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <Input
            aria-label="Ticket"
            placeholder="Ticket, e.g. PD-2"
            className="pl-9"
            defaultValue={filters.ticket}
            onKeyDown={(e) =>
              e.key === 'Enter' && setFilter('ticket', e.currentTarget.value.trim())
            }
            onBlur={(e) => setFilter('ticket', e.currentTarget.value.trim())}
          />
        </div>
        <Select
          value={filters.result || ANY}
          onValueChange={(value) => setFilter('result', value === ANY ? '' : value)}
        >
          <SelectTrigger aria-label="Result" className="w-full sm:w-48">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {RESULTS.map((r) => (
              <SelectItem key={r.value} value={r.value}>
                {r.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Toolbar>

      {runs.isError && runs.error.name !== 'UnauthorizedError' && (
        <ErrorMessage>Could not load runs: {runs.error.message}</ErrorMessage>
      )}

      <Card className="gap-0 py-0">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="pl-4">Result</TableHead>
              <TableHead>Ticket</TableHead>
              <TableHead className="hidden lg:table-cell">Repository</TableHead>
              <TableHead className="hidden sm:table-cell">PR</TableHead>
              <TableHead className="text-right">Passed</TableHead>
              <TableHead className="hidden text-right md:table-cell">Credits</TableHead>
              <TableHead className="hidden pr-4 md:table-cell">Started</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {runs.isPending &&
              [0, 1, 2, 3].map((row) => (
                <TableRow key={row}>
                  <TableCell colSpan={7} className="px-4">
                    <Skeleton className="h-5 w-full" />
                  </TableCell>
                </TableRow>
              ))}

            {runs.data?.runs.length === 0 && (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={7}>
                  <EmptyState icon={FlaskConical} title="No runs match">
                    Label a PR <code>ready-for-qa</code> on a switched-on repository to start one,
                    or clear the filters.
                  </EmptyState>
                </TableCell>
              </TableRow>
            )}

            {runs.data?.runs.map((run) => (
              <TableRow
                key={run.id}
                className="cursor-pointer"
                onClick={() => router.push(`/runs/${run.id}`)}
              >
                <TableCell className="pl-4">
                  <RunOutcome run={run} />
                </TableCell>
                <TableCell className="font-medium">
                  {/* A real link too, for keyboard users and opening in a new tab. */}
                  <Link
                    href={`/runs/${run.id}`}
                    onClick={(e) => e.stopPropagation()}
                    className="hover:underline"
                  >
                    {run.ticket}
                  </Link>
                </TableCell>
                <TableCell className="hidden max-w-64 truncate text-muted-foreground lg:table-cell">
                  {run.repo}
                </TableCell>
                <TableCell className="hidden text-muted-foreground sm:table-cell">
                  #{run.pr}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {run.total == null ? '–' : `${run.passed}/${run.total}`}
                </TableCell>
                <TableCell className="hidden text-right tabular-nums md:table-cell">
                  {credits.format(run.usage?.costUsd)}
                </TableCell>
                <TableCell className="hidden pr-4 text-muted-foreground md:table-cell">
                  {formatDate(run.startedAt)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>

      {runs.data && (
        <Pagination
          page={filters.page}
          pages={pages}
          total={runs.data.total}
          onPage={(page) => setFilter('page', String(page))}
        />
      )}
    </PageBody>
  );
}
