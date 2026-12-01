'use client';

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ChevronDown, ExternalLink, MessageSquareCode, ThumbsDown, ThumbsUp } from 'lucide-react';
import { useState } from 'react';
import {
  EmptyState,
  ErrorMessage,
  PageBody,
  PageHeader,
  Pagination,
  RepoSelect,
  Toolbar,
} from '@/components/page';
import { StatusBadge } from '@/components/run-status';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { getRepos, getReviews, type ReviewFinding, type ReviewItem } from '@/lib/api';
import { useCredits } from '@/lib/credits';
import { formatDate } from '@/lib/format';

const SEVERITY = {
  P0: { variant: 'critical', label: 'P0' },
  P1: { variant: 'serious', label: 'P1' },
  P2: { variant: 'secondary', label: 'P2' },
} as const;

const TRIGGER = {
  label: 'Label',
  comment: '@verdictqa review',
  push: 'Push',
  closed: 'PR closed',
} as const;

/** Code reviews: every review with its findings, newest first. */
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
    <PageBody>
      <PageHeader
        title="Code reviews"
        description={
          <>
            Reviews, newest first. Ask for one with the <code>verdictqa-review</code> label or an{' '}
            <code>@verdictqa review</code> comment on a PR.
          </>
        }
      />

      <Toolbar>
        <RepoSelect
          repos={repos.data?.repos}
          value={repo}
          onChange={(next) => {
            setRepo(next);
            setPage(1);
          }}
          allLabel="All repositories"
          className="w-full"
        />
      </Toolbar>

      {reviews.isError && reviews.error.name !== 'UnauthorizedError' && (
        <ErrorMessage>Could not load reviews: {reviews.error.message}</ErrorMessage>
      )}

      {reviews.isPending && (
        <div className="grid gap-3">
          {[0, 1, 2].map((key) => (
            <Skeleton key={key} className="h-20 w-full rounded-xl" />
          ))}
        </div>
      )}
      {reviews.data?.reviews.length === 0 && (
        <Card>
          <EmptyState icon={MessageSquareCode} title="No reviews yet">
            Add the <code>verdictqa-review</code> label to a PR on a switched-on repository.
          </EmptyState>
        </Card>
      )}

      <div className="grid gap-3">
        {reviews.data?.reviews.map((review) => (
          <ReviewCard key={review.id} review={review} />
        ))}
      </div>

      {reviews.data && (
        <Pagination page={page} pages={pages} total={reviews.data.total} onPage={setPage} />
      )}
    </PageBody>
  );
}

/** Why a review ran at its level: the source, any cap or floor, and the auto score. */
function levelWhy(review: ReviewItem) {
  const [source = '', ...changes] = (review.levelSource ?? '').split('+');
  let why = source === 'repo' ? 'repo maximum (auto off)' : source;
  if (source === 'auto' && review.autoScore !== null) {
    why += ` · score ${review.autoScore}: ${(review.autoReasons ?? []).join('; ')}`;
  }
  if (changes.includes('capped')) why += ' · capped at the repo maximum';
  if (changes.includes('floor')) why += ' · raised to the floor';
  return why;
}

function ReviewCard({ review }: { review: ReviewItem }) {
  const credits = useCredits();
  const bySeverity = (['P0', 'P1', 'P2'] as const)
    .map(
      (severity) =>
        [severity, review.findings.filter((f) => f.severity === severity).length] as const,
    )
    .filter(([, count]) => count > 0);

  return (
    <details
      className="group overflow-hidden rounded-xl border bg-card shadow-xs"
      open={review.findings.some((f) => f.severity === 'P0')}
    >
      <summary className="flex cursor-pointer list-none flex-col gap-3 p-4 outline-none hover:bg-muted/40 focus-visible:bg-muted/40 sm:flex-row sm:items-center [&::-webkit-details-marker]:hidden">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <ChevronDown
            className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180"
            aria-hidden
          />
          <div className="min-w-0">
            <p className="truncate font-medium">
              {review.repo} <span className="text-muted-foreground">#{review.pr}</span>
            </p>
            <p className="truncate text-xs text-muted-foreground">
              {TRIGGER[review.trigger]} · {formatDate(review.createdAt)}
            </p>
            {review.level && (
              <p className="truncate text-xs text-muted-foreground">{levelWhy(review)}</p>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 pl-7 sm:pl-0">
          {review.status !== 'done' || review.error ? (
            <StatusBadge status={review.error ? 'failed' : review.status} />
          ) : bySeverity.length === 0 ? (
            <Badge variant="good">No findings</Badge>
          ) : (
            bySeverity.map(([severity, count]) => (
              <Badge key={severity} variant={SEVERITY[severity].variant}>
                {count} {severity}
              </Badge>
            ))
          )}
          {review.confidence !== null && (
            <Badge variant="outline" className="tabular-nums">
              Confidence {review.confidence}/5
            </Badge>
          )}
          {review.level && (
            <Badge variant="outline">
              Level {review.level.charAt(0).toUpperCase() + review.level.slice(1)}
            </Badge>
          )}
          <span className="text-xs text-muted-foreground tabular-nums">
            {review.usage
              ? `${review.usage.calls} calls · ${credits.format(review.usage.costUsd)} credits`
              : '–'}
          </span>
          {review.reviewUrl && (
            <a
              href={review.reviewUrl}
              target="_blank"
              rel="noreferrer"
              onClick={(e) => e.stopPropagation()}
              className="inline-flex items-center gap-1 text-xs font-medium hover:underline"
            >
              GitHub <ExternalLink className="size-3.5" aria-hidden />
            </a>
          )}
        </div>
      </summary>
      <div className="space-y-4 border-t p-4">
        {review.error && <ErrorMessage>{review.error}</ErrorMessage>}
        {review.summary && (
          <p className="max-w-4xl text-sm whitespace-pre-line text-muted-foreground">
            {review.summary}
          </p>
        )}
        {review.findings.length > 0 ? (
          <ul className="divide-y rounded-lg border">
            {review.findings.map((finding) => (
              <Finding key={finding.id} finding={finding} />
            ))}
          </ul>
        ) : (
          !review.error && <p className="text-sm text-muted-foreground">No findings.</p>
        )}
      </div>
    </details>
  );
}

function Finding({ finding }: { finding: ReviewFinding }) {
  return (
    <li className="grid gap-2 p-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Badge variant={SEVERITY[finding.severity].variant}>{finding.severity}</Badge>
        <span className="font-medium">{finding.title}</span>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <code className="rounded bg-muted px-1.5 py-0.5 break-all">
          {finding.path}:{finding.line}
        </code>
        <span>{finding.inline ? 'inline comment' : 'in the summary'}</span>
        {finding.kind && <span>{finding.kind}</span>}
        {(finding.thumbsUp > 0 || finding.thumbsDown > 0) && (
          <span className="inline-flex items-center gap-2 tabular-nums">
            <span className="inline-flex items-center gap-1">
              <ThumbsUp className="size-3" aria-label="thumbs up" /> {finding.thumbsUp}
            </span>
            <span className="inline-flex items-center gap-1">
              <ThumbsDown className="size-3" aria-label="thumbs down" /> {finding.thumbsDown}
            </span>
          </span>
        )}
        {finding.addressed && <Badge variant="good">Addressed</Badge>}
      </div>
      <p className="text-sm text-muted-foreground">{finding.body}</p>
    </li>
  );
}
