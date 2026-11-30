'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, FolderGit2, Lock, Search } from 'lucide-react';
import { useState } from 'react';
import { EmptyState, ErrorMessage, PageBody, PageHeader, Toolbar } from '@/components/page';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Segmented } from '@/components/ui/segmented';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { getRepos, setRepoEnabled, type ReposResponse } from '@/lib/api';

const REPOS = ['repos'] as const;

const SHOW = [
  { value: 'all', label: 'All' },
  { value: 'on', label: 'On' },
  { value: 'off', label: 'Off' },
] as const;

/** One switch per repo the App can reach, plus a link to install it on more. */
export default function ReposPage() {
  const queryClient = useQueryClient();
  const repos = useQuery({ queryKey: REPOS, queryFn: getRepos });
  const [search, setSearch] = useState('');
  const [show, setShow] = useState<(typeof SHOW)[number]['value']>('all');

  // Flip the switch at once; roll back if the API refuses.
  const toggle = useMutation({
    mutationFn: ({ fullName, enabled }: { fullName: string; enabled: boolean }) =>
      setRepoEnabled(fullName, enabled),
    onMutate: async ({ fullName, enabled }) => {
      await queryClient.cancelQueries({ queryKey: REPOS });
      const previous = queryClient.getQueryData<ReposResponse>(REPOS);
      queryClient.setQueryData<ReposResponse>(
        REPOS,
        (data) =>
          data && {
            ...data,
            repos: data.repos.map((r) => (r.fullName === fullName ? { ...r, enabled } : r)),
          },
      );
      return { previous };
    },
    onError: (_error, _vars, context) => {
      if (context?.previous) queryClient.setQueryData(REPOS, context.previous);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: REPOS }),
  });

  const all = repos.data?.repos ?? [];
  const enabledCount = all.filter((r) => r.enabled).length;
  const needle = search.trim().toLowerCase();
  const visible = all.filter(
    (r) =>
      r.fullName.toLowerCase().includes(needle) &&
      (show === 'all' || (show === 'on') === r.enabled),
  );
  const installUrl = repos.data?.installUrl;

  return (
    <PageBody>
      <PageHeader
        title="Repositories"
        description={
          <>
            A repository does nothing until it's switched on. Then PRs labelled{' '}
            <code>ready-for-qa</code> are tested and <code>verdictqa-review</code> are reviewed.
          </>
        }
        actions={
          installUrl && (
            <Button asChild variant="outline">
              <a href={installUrl} target="_blank" rel="noreferrer">
                Install on more repos <ExternalLink aria-hidden />
              </a>
            </Button>
          )
        }
      />

      {repos.isError && repos.error.name !== 'UnauthorizedError' && (
        <ErrorMessage>Could not load your repositories: {repos.error.message}</ErrorMessage>
      )}
      {toggle.isError && (
        <ErrorMessage>Could not change the switch: {toggle.error.message}</ErrorMessage>
      )}

      <Card className="gap-0 py-0">
        <div className="flex flex-col gap-3 border-b p-4 sm:flex-row sm:items-center sm:justify-between">
          <Toolbar>
            <div className="relative w-full sm:w-72">
              <Search
                className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden
              />
              <Input
                type="search"
                aria-label="Search repositories"
                placeholder="Search repositories"
                className="pl-9"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <Segmented label="Show" value={show} onChange={setShow} options={[...SHOW]} />
          </Toolbar>
          {repos.data && (
            <p className="text-sm text-muted-foreground tabular-nums">
              <span className="font-medium text-foreground">{enabledCount}</span> of {all.length}{' '}
              switched on
            </p>
          )}
        </div>

        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="pl-4">Repository</TableHead>
              <TableHead className="hidden md:table-cell">Installed on</TableHead>
              <TableHead className="hidden sm:table-cell">Status</TableHead>
              <TableHead className="w-20 pr-4 text-right">Agent</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {repos.isPending &&
              [0, 1, 2, 3].map((row) => (
                <TableRow key={row}>
                  <TableCell className="pl-4" colSpan={3}>
                    <Skeleton className="h-4 w-56" />
                  </TableCell>
                  <TableCell className="pr-4">
                    <Skeleton className="ml-auto h-5 w-9 rounded-full" />
                  </TableCell>
                </TableRow>
              ))}

            {repos.data && visible.length === 0 && (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={4}>
                  <EmptyState
                    icon={FolderGit2}
                    title={all.length === 0 ? 'No repositories yet' : 'No match'}
                  >
                    {all.length === 0
                      ? 'Install the GitHub App on a repository to see it here.'
                      : 'Try another name or show all repositories.'}
                  </EmptyState>
                </TableCell>
              </TableRow>
            )}

            {visible.map((repo) => (
              <TableRow key={repo.fullName}>
                <TableCell className="max-w-0 pl-4 font-medium">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate">{repo.fullName}</span>
                    {repo.private && (
                      <Lock
                        className="size-3.5 shrink-0 text-muted-foreground"
                        aria-label="private"
                      />
                    )}
                  </span>
                </TableCell>
                <TableCell className="hidden text-muted-foreground md:table-cell">
                  {repo.account}
                </TableCell>
                <TableCell className="hidden sm:table-cell">
                  {repo.enabled ? (
                    <Badge variant="good">On</Badge>
                  ) : (
                    <Badge variant="secondary">Off</Badge>
                  )}
                </TableCell>
                <TableCell className="pr-4 text-right">
                  <Switch
                    checked={repo.enabled}
                    onCheckedChange={(enabled) =>
                      toggle.mutate({ fullName: repo.fullName, enabled })
                    }
                    aria-label={`Run the agent on ${repo.fullName}`}
                  />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
    </PageBody>
  );
}
