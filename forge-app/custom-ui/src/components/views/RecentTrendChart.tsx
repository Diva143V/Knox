import React from 'react';
import { Activity } from 'lucide-react';
import type { KnoxDecision } from '../../../../src/domain/types';

export interface TrendDayData {
  dayName: string;
  dateStr: string;
  isoDate: string;
  count: number;
  isToday: boolean;
}

export interface TrendSummary {
  days: TrendDayData[];
  maxCount: number;
  total7Days: number;
  dailyAvg: string;
}

export interface RecentTrendChartProps {
  decisions: KnoxDecision[];
  recentActivityByDay?: Array<{ date: string; count: number }>;
  nowMs?: number;
}

/**
 * Aggregates decisions (or fallback StatusReport day counts) into a 7-day
 * local-calendar series ending at `nowMs`.
 */
export function buildTrendDays(
  decisions: KnoxDecision[],
  recentActivityByDay?: Array<{ date: string; count: number }>,
  nowMs: number = Date.now(),
): TrendSummary {
  const byDayMap = new Map<string, number>();
  if (decisions.length === 0 && recentActivityByDay) {
    for (const entry of recentActivityByDay) {
      byDayMap.set(entry.date, (byDayMap.get(entry.date) ?? 0) + entry.count);
    }
  }

  const days: TrendDayData[] = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(nowMs);
    d.setDate(d.getDate() - i);
    d.setHours(0, 0, 0, 0);

    const nextDay = new Date(d);
    nextDay.setDate(nextDay.getDate() + 1);

    const pad = (n: number) => String(n).padStart(2, '0');
    const isoDate = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const dayName =
      i === 0 ? 'Today' : d.toLocaleDateString(undefined, { weekday: 'short' });
    const dateStr = d.toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
    });

    const count =
      decisions.length > 0
        ? decisions.filter((decision) => {
            const actTime = new Date(decision.createdAt).getTime();
            return actTime >= d.getTime() && actTime < nextDay.getTime();
          }).length
        : (byDayMap.get(isoDate) ?? 0);

    days.push({ dayName, dateStr, isoDate, count, isToday: i === 0 });
  }

  const maxCount = Math.max(...days.map((d) => d.count), 1);
  const total7Days = days.reduce((acc, d) => acc + d.count, 0);
  const dailyAvg = (total7Days / 7).toFixed(1);

  return { days, maxCount, total7Days, dailyAvg };
}

export const RecentTrendChart: React.FC<RecentTrendChartProps> = ({
  decisions,
  recentActivityByDay,
  nowMs,
}) => {
  const { days, maxCount, total7Days, dailyAvg } = buildTrendDays(
    decisions,
    recentActivityByDay,
    nowMs,
  );

  const svgWidth = 600;
  const svgHeight = 168;
  const padLeft = 36;
  const padRight = 36;
  const padTop = 28;
  const padBottom = 40;
  const plotWidth = svgWidth - padLeft - padRight;
  const plotHeight = svgHeight - padTop - padBottom;

  const points = days.map((d, index) => {
    const x = padLeft + (index / Math.max(days.length - 1, 1)) * plotWidth;
    const y = svgHeight - padBottom - (d.count / maxCount) * plotHeight;
    return { x, y, data: d };
  });

  const polylinePoints = points.map((p) => `${p.x},${p.y}`).join(' ');
  const areaPath =
    points.length > 0
      ? `M ${points[0].x},${svgHeight - padBottom} ` +
        points.map((p) => `L ${p.x},${p.y}`).join(' ') +
        ` L ${points[points.length - 1].x},${svgHeight - padBottom} Z`
      : '';

  return (
    <section
      className="space-y-4 rounded-lg border border-[var(--border)] bg-[var(--card)] p-5"
      aria-labelledby="trend-chart-title"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Activity className="size-4 text-[var(--primary)]" aria-hidden />
          <h2
            id="trend-chart-title"
            className="text-sm font-semibold tracking-tight text-[var(--foreground)]"
          >
            7-Day Activity Trend
          </h2>
          <span className="rounded-sm border border-[var(--border)] bg-[var(--background)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--muted-foreground)]">
            Last 7 Days
          </span>
        </div>

        <div className="flex items-center gap-4 font-mono text-xs">
          <div className="flex items-center gap-1.5 text-[var(--muted-foreground)]">
            <span>Total</span>
            <span className="font-semibold tabular-nums text-[var(--foreground)]">
              {total7Days}
            </span>
          </div>
          <div className="flex items-center gap-1.5 text-[var(--muted-foreground)]">
            <span>Daily avg</span>
            <span className="font-semibold tabular-nums text-[var(--foreground)]">
              {dailyAvg}
            </span>
          </div>
        </div>
      </div>

      {total7Days === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-md border border-dashed border-[var(--border)] bg-[var(--background)]/40 px-4 py-8 text-center">
          <Activity className="size-5 text-[var(--muted-foreground)]" aria-hidden />
          <p className="mt-2 text-xs font-medium text-[var(--foreground)]">
            No activity in the last 7 days
          </p>
          <p className="mt-1 text-[11px] text-[var(--muted-foreground)]">
            New indexed decisions will appear here as a velocity sparkline.
          </p>
        </div>
      ) : (
        <div className="w-full overflow-hidden">
          <svg
            viewBox={`0 0 ${svgWidth} ${svgHeight}`}
            className="h-40 w-full sm:h-44"
            role="img"
            aria-label={`Activity over 7 days. Total ${total7Days}, daily average ${dailyAvg}.`}
          >
            <line
              x1={padLeft}
              y1={padTop}
              x2={svgWidth - padRight}
              y2={padTop}
              stroke="var(--border)"
              strokeDasharray="3 3"
              strokeOpacity="0.5"
            />
            <line
              x1={padLeft}
              y1={padTop + plotHeight / 2}
              x2={svgWidth - padRight}
              y2={padTop + plotHeight / 2}
              stroke="var(--border)"
              strokeDasharray="3 3"
              strokeOpacity="0.5"
            />
            <line
              x1={padLeft}
              y1={svgHeight - padBottom}
              x2={svgWidth - padRight}
              y2={svgHeight - padBottom}
              stroke="var(--border)"
              strokeOpacity="0.7"
            />

            <path d={areaPath} fill="var(--foreground)" fillOpacity="0.04" />

            <polyline
              fill="none"
              stroke="var(--muted-foreground)"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              points={polylinePoints}
            />

            {points.map((p, idx) => (
              <g key={idx}>
                <title>
                  {`${p.data.dayName} ${p.data.dateStr}: ${p.data.count} decisions`}
                </title>
                {p.data.count > 0 && (
                  <circle
                    cx={p.x}
                    cy={p.y}
                    r={5}
                    fill="none"
                    stroke="var(--primary)"
                    strokeWidth="1.5"
                    opacity={0.35}
                  />
                )}
                <circle
                  cx={p.x}
                  cy={p.y}
                  r={p.data.isToday ? 4.5 : 3.5}
                  fill={p.data.isToday ? 'var(--primary)' : 'var(--muted-foreground)'}
                  stroke="var(--card)"
                  strokeWidth="2"
                />
                <text
                  x={p.x}
                  y={p.y - 10}
                  textAnchor="middle"
                  fill="var(--foreground)"
                  className="font-mono text-xs font-medium"
                >
                  {p.data.count}
                </text>
                <text
                  x={p.x}
                  y={svgHeight - padBottom + 16}
                  textAnchor="middle"
                  fill={p.data.isToday ? 'var(--primary)' : 'var(--muted-foreground)'}
                  className="font-mono text-[11px]"
                >
                  {p.data.dayName}
                </text>
                <text
                  x={p.x}
                  y={svgHeight - padBottom + 29}
                  textAnchor="middle"
                  fill="var(--muted-foreground)"
                  opacity="0.75"
                  className="font-mono text-[10px]"
                >
                  {p.data.dateStr}
                </text>
              </g>
            ))}
          </svg>
        </div>
      )}
    </section>
  );
};
