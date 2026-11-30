'use client';

import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  type TooltipProps,
} from 'recharts';
import type { Overview } from '@/lib/api';
import { formatDay } from '@/lib/format';

type Day = Overview['daily'][number];

const AXIS = { fontSize: 12, fill: 'var(--muted-foreground)' };

/** A legend chip: the swatch carries identity, the text stays in text colors. */
export function LegendItem({ color, label }: { color: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      <span className="size-2.5 rounded-[3px]" style={{ background: color }} aria-hidden />
      {label}
    </span>
  );
}

function ChartTooltip({
  active,
  payload,
  label,
  format = (value) => String(value),
}: TooltipProps<number, string> & { format?: (value: number) => string }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="min-w-36 rounded-lg border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md">
      <p className="mb-1.5 font-medium">{formatDay(String(label))}</p>
      <div className="grid gap-1">
        {payload.map((entry) => (
          <div key={entry.dataKey as string} className="flex items-center justify-between gap-4">
            <span className="inline-flex items-center gap-1.5 text-muted-foreground">
              <span
                className="size-2 rounded-[2px]"
                style={{ background: entry.color }}
                aria-hidden
              />
              {entry.name}
            </span>
            <span className="font-medium tabular-nums">{format(Number(entry.value))}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Test runs and code reviews per day, stacked. */
export function ActivityChart({ daily }: { daily: Day[] }) {
  return (
    <>
      <div className="h-64 w-full" aria-hidden>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart
            data={daily}
            margin={{ top: 8, right: 4, bottom: 0, left: -12 }}
            barCategoryGap="22%"
          >
            <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
            <XAxis
              dataKey="date"
              tickFormatter={formatDay}
              tickLine={false}
              axisLine={false}
              minTickGap={28}
              tick={AXIS}
            />
            <YAxis allowDecimals={false} tickLine={false} axisLine={false} width={40} tick={AXIS} />
            <Tooltip cursor={{ fill: 'var(--accent)', opacity: 0.6 }} content={<ChartTooltip />} />
            <Bar
              dataKey="runs"
              name="Test runs"
              stackId="activity"
              fill="var(--chart-runs)"
              stroke="var(--card)"
              strokeWidth={1}
              radius={[4, 4, 0, 0]}
              maxBarSize={28}
              animationDuration={500}
            />
            <Bar
              dataKey="reviews"
              name="Code reviews"
              stackId="activity"
              fill="var(--chart-reviews)"
              stroke="var(--card)"
              strokeWidth={1}
              radius={[4, 4, 0, 0]}
              maxBarSize={28}
              animationDuration={500}
            />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <DataTable
        caption="Test runs and code reviews per day"
        columns={['Day', 'Test runs', 'Code reviews']}
        rows={daily.map((day) => [formatDay(day.date), day.runs, day.reviews])}
      />
    </>
  );
}

/** Credits used per day, one series. `format` turns list-price cost into credits. */
export function CreditsChart({
  daily,
  format,
}: {
  daily: Day[];
  format: (costUsd: number) => string;
}) {
  return (
    <>
      <div className="h-64 w-full" aria-hidden>
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={daily} margin={{ top: 8, right: 4, bottom: 0, left: -4 }}>
            <defs>
              <linearGradient id="cost-fill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--chart-cost)" stopOpacity={0.28} />
                <stop offset="100%" stopColor="var(--chart-cost)" stopOpacity={0.02} />
              </linearGradient>
            </defs>
            <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
            <XAxis
              dataKey="date"
              tickFormatter={formatDay}
              tickLine={false}
              axisLine={false}
              minTickGap={28}
              tick={AXIS}
            />
            <YAxis
              tickLine={false}
              axisLine={false}
              width={48}
              tick={AXIS}
              tickFormatter={(value: number) => format(value)}
            />
            <Tooltip
              cursor={{ stroke: 'var(--muted-foreground)', strokeDasharray: '3 3' }}
              content={<ChartTooltip format={format} />}
            />
            <Area
              type="monotone"
              dataKey="costUsd"
              name="Credits"
              stroke="var(--chart-cost)"
              strokeWidth={2}
              fill="url(#cost-fill)"
              animationDuration={500}
              activeDot={{ r: 4, strokeWidth: 2, stroke: 'var(--card)' }}
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
      <DataTable
        caption="Credits used per day"
        columns={['Day', 'Credits']}
        rows={daily.map((day) => [formatDay(day.date), format(day.costUsd)])}
      />
    </>
  );
}

/** The chart's numbers for screen readers. */
function DataTable({
  caption,
  columns,
  rows,
}: {
  caption: string;
  columns: string[];
  rows: (string | number)[][];
}) {
  return (
    <table className="sr-only">
      <caption>{caption}</caption>
      <thead>
        <tr>
          {columns.map((column) => (
            <th key={column} scope="col">
              {column}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={String(row[0])}>
            {row.map((cell, index) => (
              <td key={index}>{cell}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
