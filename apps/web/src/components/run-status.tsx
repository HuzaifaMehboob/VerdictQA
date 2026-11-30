import {
  AlertTriangle,
  CheckCircle2,
  CircleDashed,
  Loader2,
  XCircle,
  type LucideIcon,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import type { RunResult, RunSummary } from '@/lib/api';
import { cn } from '@/lib/utils';

export { formatCost, formatDate } from '@/lib/format';

type Variant = 'good' | 'warning' | 'serious' | 'critical' | 'secondary';

/** One place for what each state is called and how it looks: icon + word + status color. */
export const STATUS: Record<string, { label: string; icon: LucideIcon; variant: Variant }> = {
  passed: { label: 'Passed', icon: CheckCircle2, variant: 'good' },
  real_bug: { label: 'Real bug', icon: XCircle, variant: 'critical' },
  attention: { label: 'Needs attention', icon: AlertTriangle, variant: 'warning' },
  running: { label: 'Running', icon: Loader2, variant: 'secondary' },
  crashed: { label: 'Crashed', icon: AlertTriangle, variant: 'serious' },
  queued: { label: 'Queued', icon: CircleDashed, variant: 'secondary' },
  done: { label: 'Reviewed', icon: CheckCircle2, variant: 'good' },
  failed: { label: 'Failed', icon: XCircle, variant: 'serious' },
  finished: { label: 'Finished', icon: CheckCircle2, variant: 'secondary' },
};

export function StatusBadge({ status, className }: { status: string; className?: string }) {
  const { label, icon: Icon, variant } = STATUS[status] ?? STATUS.finished!;
  return (
    <Badge variant={variant} className={className}>
      <Icon className={cn(status === 'running' && 'animate-spin')} aria-hidden />
      {label}
    </Badge>
  );
}

/** ✓ passed, ✗ real bug, ⚠ needs attention (or running / crashed) for a whole run. */
export function RunOutcome({ run }: { run: Pick<RunSummary, 'status' | 'outcome'> }) {
  return (
    <StatusBadge status={run.status === 'finished' ? (run.outcome ?? 'attention') : run.status} />
  );
}

/** ✓ / ✗ / ⚠ for one criterion: a failure is ✗ only when triage called it a real bug. */
export function ResultIcon({ result }: { result: Pick<RunResult, 'status' | 'verdict'> }) {
  if (result.status === 'pass') {
    return <CheckCircle2 className="size-5 shrink-0 text-status-good" aria-label="passed" />;
  }
  if (result.status === 'fail' && result.verdict === 'real_bug') {
    return <XCircle className="size-5 shrink-0 text-status-critical" aria-label="real bug" />;
  }
  return (
    <AlertTriangle className="size-5 shrink-0 text-status-warning" aria-label="needs attention" />
  );
}
