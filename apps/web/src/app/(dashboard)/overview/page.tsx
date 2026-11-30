'use client';

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import {
  Activity,
  ArrowRight,
  Coins,
  Cpu,
  FlaskConical,
  GitPullRequest,
  MessageSquareCode,
} from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { ActivityChart, CreditsChart, LegendItem } from '@/components/charts';
import { EmptyState, ErrorMessage, PageBody, PageHeader } from '@/components/page';
import { STATUS, StatusBadge } from '@/components/run-status';
import { StatCard, StatCardSkeleton } from '@/components/stat-card';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Segmented } from '@/components/ui/segmented';
import { Skeleton } from '@/components/ui/skeleton';
import { getOverview, type Overview } from '@/lib/api';
import { useCredits } from '@/lib/credits';
import { formatCompact, formatNumber, formatRelative, percentChange } from '@/lib/format';
import { cn } from '@/lib/utils';

const RANGES = [
  { value: '7', label: '7 days' },
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
] as const;

type Range = (typeof RANGES)[number]['value'];

const formatUsd = (usd: number) => `$${usd.toFixed(2)}`;

/** The landing page: what VerdictQA did in the chosen period, at a glance. */
export default function OverviewPage() {
  const [range, setRange] = useState<Range>('30');
  const days = Number(range);
  const overview = useQuery({
    queryKey: ['overview', days],
    queryFn: () => getOverview(days),
    placeholderData: keepPreviousData,
    refetchInterval: 30_000,
  });
  const data = overview.data;
  const credits = useCredits();

  return (
    <PageBody>
      <PageHeader
        title="Overview"
        description="Pull requests tested against their Jira criteria and reviewed for bugs, with the model usage behind them."
        actions={
          <Segmented label="Period" value={range} onChange={setRange} options={[...RANGES]} />
        }
      />

      {overview.isError && overview.error.name !== 'UnauthorizedError' && (
        <ErrorMessage>Could not load the overview: {overview.error.message}</ErrorMessage>
      )}

      <section aria-label="Totals" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {data ? (
          <StatCards data={data} />
        ) : (
          [0, 1, 2, 3].map((key) => <StatCardSkeleton key={key} />)
        )}
      </section>

      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="min-w-0 xl:col-span-2">
          <CardHeader>
            <CardTitle>Activity</CardTitle>
            <CardDescription>Test runs and code reviews per day</CardDescription>
            <CardAction className="flex flex-wrap gap-3">
              <LegendItem color="var(--chart-runs)" label="Test runs" />
              <LegendItem color="var(--chart-reviews)" label="Code reviews" />
            </CardAction>
          </CardHeader>
          <CardContent>
            {data ? <ActivityChart daily={data.daily} /> : <Skeleton className="h-64" />}
          </CardContent>
        </Card>
        <OutcomesCard data={data} />
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="min-w-0 xl:col-span-2">
          <CardHeader>
            <CardTitle>Credits used</CardTitle>
            <CardDescription>
              Per day. 1 credit is {formatUsd(credits.creditValueUsd)} of model usage at list price.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {data ? (
              <CreditsChart daily={data.daily} format={credits.format} />
            ) : (
              <Skeleton className="h-64" />
            )}
          </CardContent>
        </Card>
        <FindingsCard data={data} />
      </div>

      <RecentActivity data={data} />
    </PageBody>
  );
}

function StatCards({ data }: { data: Overview }) {
  const credits = useCredits();
  const { current: now, previous: before, days } = data;
  return (
    <>
      <StatCard
        label="PRs tested"
        icon={FlaskConical}
        value={formatNumber(now.prsTested)}
        change={percentChange(now.prsTested, before.prsTested)}
        days={days}
        footnote={`${formatNumber(now.runs)} runs · ${formatNumber(now.realBugs)} real bugs found`}
      />
      <StatCard
        label="PRs reviewed"
        icon={GitPullRequest}
        value={formatNumber(now.prsReviewed)}
        change={percentChange(now.prsReviewed, before.prsReviewed)}
        days={days}
        footnote={`${formatNumber(now.reviews)} reviews · ${formatNumber(now.findings)} findings`}
      />
      <StatCard
        label="Tokens used"
        icon={Cpu}
        value={formatCompact(now.tokens)}
        change={percentChange(now.tokens, before.tokens)}
        days={days}
        footnote={`${formatNumber(now.calls)} model calls`}
      />
      <StatCard
        label="Credits used"
        icon={Coins}
        value={credits.format(now.costUsd)}
        change={percentChange(now.costUsd, before.costUsd)}
        days={days}
        footnote={
          now.prsTested + now.prsReviewed > 0
            ? `${credits.format(now.costUsd / (now.runs + now.reviews || 1))} credits per run or review`
            : 'No runs or reviews yet'
        }
      />
    </>
  );
}

/** A labelled proportion bar: the icon and word carry the meaning, the color repeats it. */
function ShareRow({
  label,
  icon,
  count,
  total,
  color,
}: {
  label: React.ReactNode;
  icon?: React.ReactNode;
  count: number;
  total: number;
  color: string;
}) {
  const share = total === 0 ? 0 : (count / total) * 100;
  return (
    <li className="grid gap-1.5">
      <div className="flex items-center justify-between gap-3 text-sm">
        <span className="inline-flex items-center gap-2">
          {icon}
          {label}
        </span>
        <span className="text-muted-foreground tabular-nums">
          <span className="font-medium text-foreground">{count}</span>
          {total > 0 && ` · ${share.toFixed(0)}%`}
        </span>
      </div>
      <div className="h-2 overflow-hidden rounded-full bg-muted" aria-hidden>
        <div className="h-full rounded-full" style={{ width: `${share}%`, background: color }} />
      </div>
    </li>
  );
}

const OUTCOME_COLORS = {
  passed: 'var(--status-good)',
  real_bug: 'var(--status-critical)',
  attention: 'var(--status-warning)',
  crashed: 'var(--status-serious)',
} as const;

function OutcomesCard({ data }: { data: Overview | undefined }) {
  const outcomes = data?.outcomes;
  const total = outcomes ? Object.values(outcomes).reduce((sum, n) => sum + n, 0) : 0;
  const passRate =
    data && data.current.criteriaTotal > 0
      ? Math.round((data.current.criteriaPassed / data.current.criteriaTotal) * 100)
      : undefined;
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>Test run outcomes</CardTitle>
        <CardDescription>
          {passRate === undefined
            ? 'No finished runs in this period'
            : `${passRate}% of acceptance criteria passed`}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {!outcomes ? (
          <Skeleton className="h-40" />
        ) : total === 0 ? (
          <EmptyState icon={FlaskConical} title="No test runs yet">
            Label a PR <code>ready-for-qa</code> on a switched-on repository.
          </EmptyState>
        ) : (
          <ul className="grid gap-4">
            {(Object.keys(OUTCOME_COLORS) as (keyof typeof OUTCOME_COLORS)[]).map((key) => {
              const { label, icon: Icon } = STATUS[key]!;
              return (
                <ShareRow
                  key={key}
                  label={label}
                  icon={
                    <Icon className="size-4" style={{ color: OUTCOME_COLORS[key] }} aria-hidden />
                  }
                  count={outcomes[key]}
                  total={total}
                  color={OUTCOME_COLORS[key]}
                />
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

const SEVERITY = [
  { key: 'P0', label: 'P0 · must fix', color: 'var(--status-critical)' },
  { key: 'P1', label: 'P1 · should fix', color: 'var(--status-serious)' },
  { key: 'P2', label: 'P2 · worth a look', color: 'var(--muted-foreground)' },
] as const;

function FindingsCard({ data }: { data: Overview | undefined }) {
  const severity = data?.severity;
  const total = severity ? severity.P0 + severity.P1 + severity.P2 : 0;
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>Review findings</CardTitle>
        <CardDescription>
          {total === 0 ? 'Nothing found in this period' : `${total} findings by severity`}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {!severity ? (
          <Skeleton className="h-40" />
        ) : total === 0 ? (
          <EmptyState icon={MessageSquareCode} title="No findings yet">
            Add the <code>verdictqa-review</code> label to a PR to get a review.
          </EmptyState>
        ) : (
          <ul className="grid gap-4">
            {SEVERITY.map(({ key, label, color }) => (
              <ShareRow key={key} label={label} count={severity[key]} total={total} color={color} />
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function RecentActivity({ data }: { data: Overview | undefined }) {
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>Recent activity</CardTitle>
        <CardDescription>The latest test runs and code reviews</CardDescription>
        <CardAction>
          <Button asChild variant="outline" size="sm">
            <Link href="/runs">
              All runs <ArrowRight aria-hidden />
            </Link>
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="px-0">
        {!data ? (
          <div className="space-y-3 px-5">
            {[0, 1, 2].map((key) => (
              <Skeleton key={key} className="h-10" />
            ))}
          </div>
        ) : data.recent.length === 0 ? (
          <EmptyState icon={Activity} title="Nothing yet">
            Runs and reviews from switched-on repositories show up here.
          </EmptyState>
        ) : (
          <ul className="divide-y border-t">
            {data.recent.map((item) => {
              const Icon = item.type === 'run' ? FlaskConical : MessageSquareCode;
              const href = item.type === 'run' ? `/runs/${item.id}` : '/reviews';
              return (
                <li key={`${item.type}-${item.id}`}>
                  <Link
                    href={href}
                    className="flex items-center gap-3 px-5 py-3 text-sm outline-none hover:bg-muted/50 focus-visible:bg-muted/50 sm:gap-4"
                  >
                    <span
                      className={cn(
                        'grid size-8 shrink-0 place-items-center rounded-md border',
                        item.type === 'run' ? 'text-chart-runs' : 'text-chart-reviews',
                      )}
                    >
                      <Icon className="size-4" aria-hidden />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">
                        {item.repo} <span className="text-muted-foreground">#{item.pr}</span>
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {item.type === 'run' ? 'Test run' : 'Code review'} · {item.detail}
                      </span>
                    </span>
                    <span className="flex shrink-0 flex-col items-end gap-1 sm:flex-row sm:items-center sm:gap-4">
                      <StatusBadge status={item.status} />
                      <time
                        dateTime={item.at}
                        className="text-xs text-muted-foreground tabular-nums sm:w-24 sm:text-right"
                      >
                        {formatRelative(item.at)}
                      </time>
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
