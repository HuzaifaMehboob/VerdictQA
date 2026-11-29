'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, Lock } from 'lucide-react';
import { Button } from '@/components/ui/button';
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

/** The repos page (QA-22): one switch per repo the App can reach, plus a link to install it on more. */
export default function ReposPage() {
  const queryClient = useQueryClient();
  const repos = useQuery({ queryKey: REPOS, queryFn: getRepos });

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

  const installUrl = repos.data?.installUrl;

  return (
    <div className="max-w-4xl space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold">Repos</h1>
          <p className="text-sm text-muted-foreground">
            Switch the agent on for a repo to test its PRs labelled <code>ready-for-qa</code>.
          </p>
        </div>
        {installUrl && (
          <Button asChild variant="outline">
            <a href={installUrl} target="_blank" rel="noreferrer">
              Install App <ExternalLink className="size-4" aria-hidden />
            </a>
          </Button>
        )}
      </div>

      {repos.isError && !(repos.error.name === 'UnauthorizedError') && (
        <p role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">
          Could not load your repos: {repos.error.message}
        </p>
      )}
      {toggle.isError && (
        <p role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">
          Could not change the switch: {toggle.error.message}
        </p>
      )}

      <div className="rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Repository</TableHead>
              <TableHead>Installed on</TableHead>
              <TableHead className="w-28 text-right">Agent</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {repos.isPending &&
              [0, 1, 2].map((row) => (
                <TableRow key={row}>
                  <TableCell>
                    <Skeleton className="h-4 w-48" />
                  </TableCell>
                  <TableCell>
                    <Skeleton className="h-4 w-24" />
                  </TableCell>
                  <TableCell className="text-right">
                    <Skeleton className="ml-auto h-5 w-9 rounded-full" />
                  </TableCell>
                </TableRow>
              ))}

            {repos.data?.repos.length === 0 && (
              <TableRow>
                <TableCell colSpan={3} className="py-10 text-center text-sm text-muted-foreground">
                  No repositories yet. Install the App on a repository to see it here.
                </TableCell>
              </TableRow>
            )}

            {repos.data?.repos.map((repo) => (
              <TableRow key={repo.fullName}>
                <TableCell className="font-medium">
                  <span className="inline-flex items-center gap-1.5">
                    {repo.fullName}
                    {repo.private && (
                      <Lock className="size-3.5 text-muted-foreground" aria-label="private" />
                    )}
                  </span>
                </TableCell>
                <TableCell className="text-muted-foreground">{repo.account}</TableCell>
                <TableCell className="text-right">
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
      </div>
    </div>
  );
}
