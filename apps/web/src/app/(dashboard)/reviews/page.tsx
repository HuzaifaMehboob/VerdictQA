'use client';

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ExternalLink } from 'lucide-react';
import { useState } from 'react';
import { formatCost, formatDate } from '@/components/run-status';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { getRepos, getReviews, type ReviewItem } from '@/lib/api';
import { cn } from '@/lib/utils';

const SEVERITY_STYLE = {
  P0: 'bg-red-100 text-red-800',
  P1: 'bg-amber-100 text-amber-800',
  P2: 'bg-muted text-muted-foreground',
} as const;

const TRIGGER = {
  label: 'label',
  comment: '@verdictqa review',
  push: 'push',
  closed: 'closed',
} as const;

/** Code reviews (week 15): every review with its findings, newest first. */
export default function ReviewsPage() {
  const [repo, setRepo] = useState('');
  const [page, setPage] = useState(1);
  const repos = useQuery({ queryKey: ['repos'], queryFn: getRepos });
  const reviews = useQuery({
    queryKey: ['reviews', repo, page],
    queryFn: () => getReviews({ repo, page }),
    placeholderData: keepPreviousData,
    refetchInterval: (query) =>
      query.state.data?.reviews.some((r) => r.status === 'queued' || r.status === 'running')
        ? 5000
        : false,
  });
  const pages = reviews.data
    ? Math.max(1, Math.ceil(reviews.data.total / reviews.data.pageSize))
    : 1;

  return (
    <div className="max-w-5xl space-y-6">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold">Reviews</h1>
        <p className="text-sm text-muted-foreground">
          Code reviews, newest first. Ask for one with the <code>verdictqa-review</code> label or an{' '}
          <code>@verdictqa review</code> comment on a PR.
        </p>
      </div>

      <select
        aria-label="Repository"
        className="h-9 rounded-md border bg-background px-3 text-sm"
        value={repo}
        onChange={(e) => {
          setRepo(e.target.value);
          setPage(1);
        }}
      >
        <option value="">All repos</option>
        {repos.data?.repos.map((r) => (
          <option key={r.fullName} value={r.fullName}>
            {r.fullName}
          </option>
        ))}
      </select>

      {reviews.isError && reviews.error.name !== 'UnauthorizedError' && (
        <p role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">
          Could not load reviews: {reviews.error.message}
        </p>
      )}
      {reviews.isPending && <Skeleton className="h-32 w-full" />}
      {reviews.data?.reviews.length === 0 && (
        <p className="rounded-lg border py-10 text-center text-sm text-muted-foreground">
          No reviews yet.
        </p>
      )}

      <div className="space-y-3">
        {reviews.data?.reviews.map((review) => (
          <ReviewCard key={review.id} review={review} />
        ))}
      </div>

      {pages > 1 && (
        <div className="flex items-center justify-end gap-3 text-sm">
          <span className="text-muted-foreground">
            Page {page} of {pages}
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={page <= 1}
            onClick={() => setPage(page - 1)}
          >
            Previous
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={page >= pages}
            onClick={() => setPage(page + 1)}
          >
            Next
          </Button>
        </div>
      )}
    </div>
  );
}

function ReviewCard({ review }: { review: ReviewItem }) {
  const bySeverity = (['P0', 'P1', 'P2'] as const)
    .map(
      (severity) =>
        [severity, review.findings.filter((f) => f.severity === severity).length] as const,
    )
    .filter(([, count]) => count > 0);

  return (
    <details className="rounded-lg border" open={review.findings.some((f) => f.severity === 'P0')}>
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-4 gap-y-2 p-4">
        <span className="font-medium">
          {review.repo} #{review.pr}
        </span>
        <span className="flex gap-1.5">
          {bySeverity.length === 0 && (
            <span className="text-sm text-muted-foreground">
              {review.status === 'done' && !review.error
                ? 'no findings'
                : (review.error ?? review.status)}
            </span>
          )}
          {bySeverity.map(([severity, count]) => (
            <span
              key={severity}
              className={cn('rounded px-1.5 py-0.5 text-xs font-medium', SEVERITY_STYLE[severity])}
            >
              {count} {severity}
            </span>
          ))}
        </span>
        {review.confidence !== null && (
          <span className="text-sm text-muted-foreground">confidence {review.confidence}/5</span>
        )}
        <span className="ml-auto flex items-center gap-4 text-sm text-muted-foreground">
          <span>{TRIGGER[review.trigger]}</span>
          <span className="tabular-nums">
            {review.usage
              ? `${review.usage.calls} calls · ${formatCost(review.usage.costUsd)}`
              : '–'}
          </span>
          <span>{formatDate(review.createdAt)}</span>
          {review.reviewUrl && (
            <a
              href={review.reviewUrl}
              target="_blank"
              rel="noreferrer"
              onClick={(e) => e.stopPropagation()}
              className="inline-flex items-center gap-1 hover:underline"
            >
              GitHub <ExternalLink className="size-3.5" aria-hidden />
            </a>
          )}
        </span>
      </summary>
      <div className="space-y-3 border-t p-4">
        {review.summary && <p className="text-sm">{review.summary}</p>}
        {review.findings.length > 0 ? (
          <ul className="space-y-3">
            {review.findings.map((finding) => (
              <li key={finding.id} className="space-y-1">
                <p className="flex flex-wrap items-center gap-2 text-sm">
                  <span
                    className={cn(
                      'rounded px-1.5 py-0.5 text-xs font-medium',
                      SEVERITY_STYLE[finding.severity],
                    )}
                  >
                    {finding.severity}
                  </span>
                  <span className="font-medium">{finding.title}</span>
                  <code className="text-xs text-muted-foreground">
                    {finding.path}:{finding.line}
                  </code>
                  {!finding.inline && (
                    <span className="text-xs text-muted-foreground">(in the summary)</span>
                  )}
                  {finding.kind && (
                    <span className="text-xs text-muted-foreground">{finding.kind}</span>
                  )}
                  {(finding.thumbsUp > 0 || finding.thumbsDown > 0) && (
                    <span className="text-xs text-muted-foreground">
                      👍 {finding.thumbsUp} · 👎 {finding.thumbsDown}
                    </span>
                  )}
                  {finding.addressed && <span className="text-xs text-green-700">addressed</span>}
                </p>
                <p className="text-sm text-muted-foreground">{finding.body}</p>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">No findings.</p>
        )}
      </div>
    </details>
  );
}
