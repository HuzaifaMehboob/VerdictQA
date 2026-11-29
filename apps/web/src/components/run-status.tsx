import { AlertTriangle, CheckCircle2, Loader2, XCircle } from 'lucide-react';
import type { RunResult, RunSummary } from '@/lib/api';
import { cn } from '@/lib/utils';

const RUN_LABELS = {
  passed: { label: 'Passed', icon: CheckCircle2, className: 'text-green-600' },
  real_bug: { label: 'Real bug', icon: XCircle, className: 'text-red-600' },
  attention: { label: 'Needs attention', icon: AlertTriangle, className: 'text-amber-600' },
  running: { label: 'Running', icon: Loader2, className: 'text-muted-foreground' },
  crashed: { label: 'Crashed', icon: AlertTriangle, className: 'text-red-600' },
} as const;

/** ✓ passed, ✗ real bug, ⚠ needs attention (or running / crashed) for a whole run. */
export function RunOutcome({ run }: { run: Pick<RunSummary, 'status' | 'outcome'> }) {
  const key = run.status === 'finished' ? (run.outcome ?? 'attention') : run.status;
  const { label, icon: Icon, className } = RUN_LABELS[key];
  return (
    <span className={cn('inline-flex items-center gap-1.5 text-sm', className)}>
      <Icon className={cn('size-4', key === 'running' && 'animate-spin')} aria-hidden />
      {label}
    </span>
  );
}

/** ✓ / ✗ / ⚠ for one criterion: a failure is ✗ only when triage called it a real bug. */
export function ResultIcon({ result }: { result: Pick<RunResult, 'status' | 'verdict'> }) {
  if (result.status === 'pass') {
    return <CheckCircle2 className="size-5 shrink-0 text-green-600" aria-label="passed" />;
  }
  if (result.status === 'fail' && result.verdict === 'real_bug') {
    return <XCircle className="size-5 shrink-0 text-red-600" aria-label="real bug" />;
  }
  return <AlertTriangle className="size-5 shrink-0 text-amber-600" aria-label="needs attention" />;
}

export function formatCost(costUsd: number | null | undefined): string {
  return costUsd == null ? '–' : `$${costUsd.toFixed(costUsd < 0.1 ? 3 : 2)}`;
}

export function formatDate(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}
