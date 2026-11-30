import { ArrowDownRight, ArrowUpRight, Minus, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';

/**
 * One headline number with its change against the previous period. The
 * change stays neutral in color: more runs or more spend is not good or bad
 * by itself.
 */
export function StatCard({
  label,
  value,
  icon: Icon,
  change,
  footnote,
  days,
}: {
  label: string;
  value: ReactNode;
  icon: LucideIcon;
  /** Percent change against the previous period; undefined when there is nothing to compare. */
  change: number | undefined;
  footnote: ReactNode;
  days: number;
}) {
  const Arrow =
    change === undefined || Math.abs(change) < 0.5
      ? Minus
      : change > 0
        ? ArrowUpRight
        : ArrowDownRight;
  return (
    <Card className="gap-3 py-5">
      <div className="flex items-center justify-between gap-2 px-5">
        <p className="text-sm font-medium text-muted-foreground">{label}</p>
        <span className="grid size-8 place-items-center rounded-md border bg-muted/50">
          <Icon className="size-4 text-muted-foreground" aria-hidden />
        </span>
      </div>
      <div className="px-5">
        <p className="text-3xl font-semibold tracking-tight tabular-nums">{value}</p>
      </div>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-5 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-0.5 rounded-md border px-1.5 py-0.5 font-medium text-foreground tabular-nums">
          <Arrow className="size-3" aria-hidden />
          {change === undefined ? 'new' : `${change > 0 ? '+' : ''}${change.toFixed(0)}%`}
        </span>
        <span>vs previous {days} days</span>
        <span className="w-full truncate">{footnote}</span>
      </div>
    </Card>
  );
}

export function StatCardSkeleton() {
  return (
    <Card className="gap-4 py-5">
      <div className="space-y-3 px-5">
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-8 w-20" />
        <Skeleton className="h-4 w-40" />
      </div>
    </Card>
  );
}
