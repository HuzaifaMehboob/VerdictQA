'use client';

import { AlertCircle, ChevronLeft, ChevronRight, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import type { Repo } from '@/lib/api';
import { cn } from '@/lib/utils';

/** Every page's title row: title and description, with actions on the right (below on phones). */
export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0 space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight text-balance">{title}</h1>
        {description && (
          <p className="max-w-3xl text-sm text-muted-foreground text-pretty">{description}</p>
        )}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

/** The column every page sits in: full width, sections spaced evenly. */
export function PageBody({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn('mx-auto flex w-full max-w-[1400px] flex-col gap-6', className)}>
      {children}
    </div>
  );
}

/** A row of filters that wraps on small screens. */
export function Toolbar({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-2 [&>*]:min-w-0">{children}</div>;
}

export function ErrorMessage({ children }: { children: ReactNode }) {
  return (
    <div
      role="alert"
      className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive"
    >
      <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div>{children}</div>
    </div>
  );
}

export function EmptyState({
  icon: Icon,
  title,
  children,
  action,
}: {
  icon: LucideIcon;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-3 px-6 py-14 text-center">
      <span className="grid size-10 place-items-center rounded-full bg-muted">
        <Icon className="size-5 text-muted-foreground" aria-hidden />
      </span>
      <div className="space-y-1">
        <p className="font-medium">{title}</p>
        {children && <p className="max-w-sm text-sm text-muted-foreground">{children}</p>}
      </div>
      {action}
    </div>
  );
}

export function Pagination({
  page,
  pages,
  total,
  onPage,
}: {
  page: number;
  pages: number;
  total: number;
  onPage: (page: number) => void;
}) {
  if (pages <= 1) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
      <span className="text-muted-foreground tabular-nums">
        {total} total · page {page} of {pages}
      </span>
      <div className="flex gap-2">
        <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>
          <ChevronLeft aria-hidden /> Previous
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={page >= pages}
          onClick={() => onPage(page + 1)}
        >
          Next <ChevronRight aria-hidden />
        </Button>
      </div>
    </div>
  );
}

/** Radix Select can't hold an empty value, so "all repos" is this sentinel. */
const ALL = '__all__';

/** Picks a repository; with `allLabel`, an extra first option means "all repos" (value ''). */
export function RepoSelect({
  repos,
  value,
  onChange,
  allLabel,
  className,
  id,
}: {
  repos: Repo[] | undefined;
  value: string;
  onChange: (repo: string) => void;
  allLabel?: string;
  className?: string;
  id?: string;
}) {
  return (
    <Select
      value={value || (allLabel ? ALL : undefined)}
      onValueChange={(next) => onChange(next === ALL ? '' : next)}
    >
      <SelectTrigger id={id} aria-label="Repository" className={cn('sm:w-72', className)}>
        <SelectValue placeholder="Choose a repository" />
      </SelectTrigger>
      <SelectContent>
        {allLabel && <SelectItem value={ALL}>{allLabel}</SelectItem>}
        {repos?.map((repo) => (
          <SelectItem key={repo.fullName} value={repo.fullName}>
            {repo.fullName}
            {!repo.enabled && <span className="text-muted-foreground"> · off</span>}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
