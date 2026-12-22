import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  BarChart2,
  Users,
  Layers,
  Activity,
  RefreshCw,
  AlertTriangle,
  FolderGit2,
  Gauge,
  Wrench,
} from "lucide-react";
import { KnoxAPI } from "@/services/api";
import { useKnoxStore } from "@/store/useKnoxStore";
import { useTokenLedgerSummary } from "@/hooks/useTokenLedgerSummary";
import type { OtelSpan } from "@/types/knox";
import { KpiCard } from "@/components/ui/KpiCard";
import { ActionBadge } from "@/components/ui/ActionBadge";
import { ActorBadge } from "@/components/ui/ActorBadge";
import { PageHeader } from "@/components/ui/PageHeader";
import { EmptyState } from "@/components/ui/EmptyState";
import { SkeletonKpi } from "@/components/ui/Skeleton";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { actorBarClass, actionTypeBarClass } from "@/lib/semantics";
import { RecentTrendChart } from "./RecentTrendChart";
import { ActivityMeter } from "@/components/layout/ActivityMeter";

interface ToolAggregate {
  tool: string;
  calls: number;
  readTokens: number;
  writeTokens: number;
  schemaTax: number;
  avgLatencyMs: number;
  errorCount: number;
}

interface DailySpanBucket {
  key: string;
  label: string;
  dateStr: string;
  calls: number;
  readTokens: number;
  writeTokens: number;
  schemaTax: number;
  totalOverhead: number;
}

function formatError(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

export const StatsView: React.FC = () => {
  const {
    status,
    actions,
    isLoading,
    refreshData,
    setActiveTab,
    activeProjectScope,
  } = useKnoxStore();

  const ledger = useTokenLedgerSummary({
    repoPath: activeProjectScope,
    refreshKey: status?.total_actions,
  });

  const [recentSpans, setRecentSpans] = useState<OtelSpan[]>([]);
  const [spansError, setSpansError] = useState<string | null>(null);
  const [isLoadingSpans, setIsLoadingSpans] = useState(false);

  const loadSpans = useCallback(async () => {
    setIsLoadingSpans(true);
    setSpansError(null);
    try {
      const spans = await KnoxAPI.getRecentSpans(null, 50, activeProjectScope);
      setRecentSpans(Array.isArray(spans) ? spans : []);
    } catch (err) {
      setSpansError(formatError(err));
    } finally {
      setIsLoadingSpans(false);
    }
  }, [activeProjectScope]);

  useEffect(() => {
    let cancelled = false;
    setIsLoadingSpans(true);
    setSpansError(null);
    KnoxAPI.getRecentSpans(null, 50, activeProjectScope)
      .then((spans) => {
        if (!cancelled) {
          setRecentSpans(Array.isArray(spans) ? spans : []);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setSpansError(formatError(err));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setIsLoadingSpans(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activeProjectScope, status?.total_actions]);

  const handleRefresh = async () => {
    await Promise.all([refreshData(), ledger.refresh(), loadSpans()]);
  };

  const toolBreakdown = useMemo<ToolAggregate[]>(() => {
    const map = new Map<
      string,
      {
        calls: number;
        readTokens: number;
        writeTokens: number;
        schemaTax: number;
        latencySum: number;
        errorCount: number;
      }
    >();
    for (const sp of recentSpans) {
      const prev = map.get(sp.tool) ?? {
        calls: 0,
        readTokens: 0,
        writeTokens: 0,
        schemaTax: 0,
        latencySum: 0,
        errorCount: 0,
      };
      prev.calls += 1;
      prev.readTokens += sp.read_tokens ?? 0;
      prev.writeTokens += sp.write_tokens ?? 0;
      prev.schemaTax += sp.schema_tax ?? 0;
      prev.latencySum += sp.latency_ms ?? 0;
      if (sp.error) prev.errorCount += 1;
      map.set(sp.tool, prev);
    }
    return Array.from(map.entries())
      .map(([tool, agg]) => ({
        tool,
        calls: agg.calls,
        readTokens: agg.readTokens,
        writeTokens: agg.writeTokens,
        schemaTax: agg.schemaTax,
        avgLatencyMs: agg.calls > 0 ? agg.latencySum / agg.calls : 0,
        errorCount: agg.errorCount,
      }))
      .sort((a, b) => b.calls - a.calls);
  }, [recentSpans]);

  const maxToolCalls = useMemo(
    () => Math.max(...toolBreakdown.map((t) => t.calls), 1),
    [toolBreakdown]
  );

  const dailyBuckets = useMemo<DailySpanBucket[]>(() => {
    const now = new Date();
    const buckets: DailySpanBucket[] = [];
    const byKey = new Map<string, DailySpanBucket>();
    for (let i = 6; i >= 0; i--) {
      const d = new Date(now);
      d.setDate(d.getDate() - i);
      d.setHours(0, 0, 0, 0);
      const key = d.toISOString().slice(0, 10);
      const bucket: DailySpanBucket = {
        key,
        label: i === 0 ? "Today" : d.toLocaleDateString(undefined, { weekday: "short" }),
        dateStr: d.toLocaleDateString(undefined, { month: "short", day: "numeric" }),
        calls: 0,
        readTokens: 0,
        writeTokens: 0,
        schemaTax: 0,
        totalOverhead: 0,
      };
      buckets.push(bucket);
      byKey.set(key, bucket);
    }
    for (const sp of recentSpans) {
      const parsed = new Date(sp.timestamp);
      if (Number.isNaN(parsed.getTime())) continue;
      parsed.setHours(0, 0, 0, 0);
      const key = parsed.toISOString().slice(0, 10);
      const target = byKey.get(key);
      if (!target) continue;
      target.calls += 1;
      target.readTokens += sp.read_tokens ?? 0;
      target.writeTokens += sp.write_tokens ?? 0;
      target.schemaTax += sp.schema_tax ?? 0;
      target.totalOverhead = target.readTokens + target.writeTokens + target.schemaTax;
    }
    return buckets;
  }, [recentSpans]);

  const maxDailyOverhead = useMemo(
    () => Math.max(...dailyBuckets.map((b) => b.totalOverhead), 1),
    [dailyBuckets]
  );
  const totalSpanDaysCalls = useMemo(
    () => dailyBuckets.reduce((acc, b) => acc + b.calls, 0),
    [dailyBuckets]
  );

  const totalActions = status?.total_actions || 1;
  const staleCount = actions.filter((a) => !a.is_current).length;

  const actorEntries = Object.entries(status?.actions_by_actor || {}).sort(
    (a, b) => b[1] - a[1]
  );
  const typeEntries = Object.entries(status?.actions_by_type || {}).sort(
    (a, b) => b[1] - a[1]
  );

  const hasDistribution = actorEntries.length > 0 || typeEntries.length > 0;

  const netPositiveSessions = ledger.summary?.net_positive_sessions ?? 0;
  const netNegativeSessions = ledger.summary?.net_negative_sessions ?? 0;
  const totalRatedSessions = netPositiveSessions + netNegativeSessions;
  const positivePct =
    totalRatedSessions > 0
      ? Math.round((netPositiveSessions / totalRatedSessions) * 100)
      : 0;
  const netTokensSavedEst = ledger.summary?.net_tokens_saved_est ?? 0;
  const totalSchemaTax = ledger.summary?.total_schema_tax ?? 0;
  const totalWriteTokens = ledger.summary?.total_write_tokens ?? 0;
  const totalReadTokens = ledger.summary?.total_read_tokens ?? 0;

  const svgWidth = 600;
  const svgHeight = 180;
  const padLeft = 40;
  const padRight = 24;
  const padTop = 24;
  const padBottom = 42;
  const plotWidth = svgWidth - padLeft - padRight;
  const plotHeight = svgHeight - padTop - padBottom;
  const slotWidth = plotWidth / dailyBuckets.length;
  const barWidth = Math.min(44, slotWidth * 0.56);

  return (
    <div className="p-5 sm:p-6 space-y-5 max-w-7xl mx-auto overflow-y-auto h-full">
      <PageHeader
        title="Metrics & Graph Health"
        description="Aggregate action metrics, actor volume, token ledger economics, and MCP observability spans."
        icon={<BarChart2 />}
        actions={
          <div className="flex items-center gap-2">
            <ActivityMeter
              mcpActive={ledger.mcpActive}
              measuredOverheadTokens={ledger.measuredOverheadTokens}
              avoidedFileTokensEst={ledger.avoidedFileTokensEst}
              error={ledger.error}
            />
            <Button
              variant="outline"
              size="sm"
              onClick={() => void handleRefresh()}
              disabled={isLoading || ledger.isLoading || isLoadingSpans}
              loading={isLoading || ledger.isLoading || isLoadingSpans}
            >
              {!(isLoading || ledger.isLoading || isLoadingSpans) && (
                <RefreshCw className="size-3.5" />
              )}
              Refresh
            </Button>
          </div>
        }
      />

      {(ledger.error || spansError) && (
        <div
          role="alert"
          className="rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger space-y-1"
        >
          {ledger.error && (
            <div className="flex items-center gap-2">
              <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
              <span>Token ledger summary failed to load: {ledger.error}</span>
            </div>
          )}
          {spansError && (
            <div className="flex items-center gap-2">
              <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
              <span>Observability spans failed to load: {spansError}</span>
            </div>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
        {isLoading && !status ? (
          Array.from({ length: 4 }).map((_, i) => <SkeletonKpi key={i} />)
        ) : (
          <>
            <KpiCard
              title="Total Actions"
              value={status?.total_actions ?? 0}
              subtitle="Persistent knowledge graph nodes"
              icon={<Activity className="text-primary" />}
              trend={{
                direction: (status?.total_actions ?? 0) > 0 ? "up" : "neutral",
                label: "Indexed",
              }}
            />
            <KpiCard
              title="Active Sessions"
              value={status?.total_sessions ?? 0}
              subtitle="Agent work contexts"
              icon={<Users className="text-plan" />}
            />
            <KpiCard
              title="Projects Tracked"
              value={status?.projects_tracked ?? 0}
              subtitle="Distinct codebases"
              icon={<FolderGit2 className="text-primary" />}
            />
            <KpiCard
              title="Superseded / Stale"
              value={staleCount}
              subtitle="Overwritten decisions/writes"
              icon={<AlertTriangle className="text-warning" />}
              badge={
                staleCount > 0
                  ? `${Math.round((staleCount / totalActions) * 100)}%`
                  : undefined
              }
            />
          </>
        )}
      </div>

      {/* Honest Token Ledger Economics & Session Balance */}
      <Card>
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 space-y-0 pb-0">
          <CardTitle className="flex items-center gap-2">
            <Gauge className="size-4 text-primary" aria-hidden />
            Token Economics &amp; Session Balance
          </CardTitle>
          <Badge variant="outline" className="font-mono">
            avoided &amp; net are ~est
          </Badge>
        </CardHeader>
        <CardContent className="pt-4 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 text-xs font-mono">
            <div className="rounded-md border border-border bg-background p-3">
              <div className="text-muted-foreground">Schema tax (measured)</div>
              <div className="mt-1 text-base font-semibold text-foreground tabular-nums">
                {totalSchemaTax.toLocaleString()}
              </div>
            </div>
            <div className="rounded-md border border-border bg-background p-3">
              <div className="text-muted-foreground">Write tok (measured)</div>
              <div className="mt-1 text-base font-semibold text-foreground tabular-nums">
                {totalWriteTokens.toLocaleString()}
              </div>
            </div>
            <div className="rounded-md border border-border bg-background p-3">
              <div className="text-muted-foreground">Read tok (measured)</div>
              <div className="mt-1 text-base font-semibold text-foreground tabular-nums">
                {totalReadTokens.toLocaleString()}
              </div>
            </div>
            <div className="rounded-md border border-border bg-background p-3">
              <div className="text-muted-foreground">Avoided file reads ~est</div>
              <div className="mt-1 text-base font-semibold text-primary tabular-nums">
                {ledger.avoidedFileTokensEst.toLocaleString()}
              </div>
            </div>
            <div className="rounded-md border border-border bg-background p-3">
              <div className="text-muted-foreground">Net saved ~est</div>
              <div
                className={`mt-1 text-base font-semibold tabular-nums ${
                  netTokensSavedEst >= 0 ? "text-success" : "text-warning"
                }`}
              >
                {netTokensSavedEst >= 0 ? "+" : ""}
                {netTokensSavedEst.toLocaleString()}
              </div>
            </div>
          </div>

          <div className="space-y-1.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-muted-foreground">
                Session balance (~est avoided vs measured overhead)
              </span>
              <span className="font-mono tabular-nums flex items-center gap-3">
                <span className="text-success">
                  {netPositiveSessions} net-positive ~est
                </span>
                <span className="text-warning">
                  {netNegativeSessions} net-negative ~est
                </span>
              </span>
            </div>
            <div
              className="h-2 w-full rounded-full overflow-hidden border border-border bg-background flex"
              role="img"
              aria-label={`${netPositiveSessions} net-positive and ${netNegativeSessions} net-negative sessions (estimated)`}
            >
              {totalRatedSessions > 0 ? (
                <>
                  <div
                    className="h-full bg-success transition-[width] duration-200"
                    style={{ width: `${positivePct}%` }}
                  />
                  <div
                    className="h-full bg-warning transition-[width] duration-200"
                    style={{ width: `${100 - positivePct}%` }}
                  />
                </>
              ) : (
                <div className="h-full w-full bg-muted" />
              )}
            </div>
          </div>
        </CardContent>
      </Card>

      <RecentTrendChart actions={actions} />

      {/* Daily MCP Span Overhead (inline SVG bars) */}
      <Card>
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 space-y-0 pb-0">
          <CardTitle className="flex items-center gap-2">
            <BarChart2 className="size-4 text-primary" aria-hidden />
            Daily MCP Overhead (7-Day Span Trend)
          </CardTitle>
          <div className="flex items-center gap-3 text-2xs font-mono text-muted-foreground">
            <span className="inline-flex items-center gap-1">
              <span className="size-2 rounded-xs bg-primary" aria-hidden />
              read
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="size-2 rounded-xs bg-success" aria-hidden />
              write
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="size-2 rounded-xs bg-warning" aria-hidden />
              schema tax
            </span>
          </div>
        </CardHeader>
        <CardContent className="pt-4">
          {totalSpanDaysCalls === 0 ? (
            <EmptyState
              compact
              icon={<BarChart2 />}
              title="No MCP span activity in the last 7 days"
              description="Tool spans recorded in telemetry/spans.jsonl will render here as daily measured token bars."
            />
          ) : (
            <div className="w-full overflow-hidden">
              <svg
                viewBox={`0 0 ${svgWidth} ${svgHeight}`}
                className="w-full h-44"
                role="img"
                aria-label={`Daily MCP measured token overhead across ${totalSpanDaysCalls} spans in the last 7 days.`}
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

                {dailyBuckets.map((b, idx) => {
                  const centerX = padLeft + slotWidth * idx + slotWidth / 2;
                  const x = centerX - barWidth / 2;
                  const baseY = svgHeight - padBottom;
                  const readH = (b.readTokens / maxDailyOverhead) * plotHeight;
                  const writeH = (b.writeTokens / maxDailyOverhead) * plotHeight;
                  const schemaH = (b.schemaTax / maxDailyOverhead) * plotHeight;
                  const totalH = readH + writeH + schemaH;

                  return (
                    <g key={b.key}>
                      <title>
                        {`${b.label} (${b.dateStr}): ${b.calls} calls | read ${b.readTokens} | write ${b.writeTokens} | schema ${b.schemaTax} tok`}
                      </title>
                      {readH > 0 && (
                        <rect
                          x={x}
                          y={baseY - readH}
                          width={barWidth}
                          height={readH}
                          rx={2}
                          fill="var(--primary)"
                        />
                      )}
                      {writeH > 0 && (
                        <rect
                          x={x}
                          y={baseY - readH - writeH}
                          width={barWidth}
                          height={writeH}
                          rx={2}
                          fill="var(--success)"
                        />
                      )}
                      {schemaH > 0 && (
                        <rect
                          x={x}
                          y={baseY - readH - writeH - schemaH}
                          width={barWidth}
                          height={schemaH}
                          rx={2}
                          fill="var(--warning)"
                        />
                      )}
                      <text
                        x={centerX}
                        y={Math.max(12, baseY - totalH - 6)}
                        textAnchor="middle"
                        fill="var(--foreground)"
                        className="text-2xs font-mono"
                      >
                        {b.totalOverhead > 0 ? b.totalOverhead.toLocaleString() : "0"}
                      </text>
                      <text
                        x={centerX}
                        y={baseY + 15}
                        textAnchor="middle"
                        fill={b.label === "Today" ? "var(--primary)" : "var(--muted-foreground)"}
                        className="text-xs"
                      >
                        {b.label}
                      </text>
                      <text
                        x={centerX}
                        y={baseY + 28}
                        textAnchor="middle"
                        fill="var(--muted-foreground)"
                        className="text-2xs font-mono opacity-75"
                      >
                        {b.calls}c
                      </text>
                    </g>
                  );
                })}
              </svg>
            </div>
          )}
          <p className="mt-2 text-xs text-muted-foreground">
            Shows measured MCP token overhead per day from recent spans (up to 50). Net savings
            (~est) are tracked at the ledger/session level above.
          </p>
        </CardContent>
      </Card>

      {!hasDistribution && !isLoading ? (
        <EmptyState
          icon={<BarChart2 />}
          title="No distribution data yet"
          description="Ingest a transcript or record agent actions to populate actor and type breakdowns."
          action={
            <Button
              variant="primary"
              size="sm"
              onClick={() => setActiveTab("ingest")}
            >
              Go to Ingest
            </Button>
          }
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <Card>
            <CardHeader className="flex-row items-center justify-between space-y-0 pb-0">
              <CardTitle className="flex items-center gap-2">
                <Users className="size-4 text-plan" aria-hidden />
                By Agent
              </CardTitle>
              <Badge variant="secondary" className="font-mono">
                {actorEntries.length} unique
              </Badge>
            </CardHeader>
            <CardContent className="pt-4 space-y-3.5">
              {actorEntries.length === 0 ? (
                <EmptyState
                  compact
                  title="No agent data"
                  description="Ingest a transcript to populate agent volume."
                />
              ) : (
                actorEntries.map(([actor, count]) => {
                  const pct = Math.round((count / totalActions) * 100);
                  const barColor = actorBarClass(actor);

                  return (
                    <div key={actor} className="space-y-1.5 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <ActorBadge actor={actor} />
                        <span className="font-mono text-muted-foreground text-sm shrink-0">
                          <span className="text-foreground font-semibold">
                            {count}
                          </span>{" "}
                          ({pct}%)
                        </span>
                      </div>
                      <div
                        className="h-1.5 w-full bg-background rounded-full overflow-hidden border border-border"
                        role="meter"
                        aria-label={`${actor} ${pct}%`}
                        aria-valuenow={pct}
                        aria-valuemin={0}
                        aria-valuemax={100}
                      >
                        <div
                          className={`h-full ${barColor} rounded-full transition-[width] duration-200`}
                          style={{ width: `${Math.max(pct, 2)}%` }}
                        />
                      </div>
                    </div>
                  );
                })
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex-row items-center justify-between space-y-0 pb-0">
              <CardTitle className="flex items-center gap-2">
                <Layers className="size-4 text-success" aria-hidden />
                By Kind
              </CardTitle>
              <Badge variant="secondary" className="font-mono">
                {typeEntries.length} kinds
              </Badge>
            </CardHeader>
            <CardContent className="pt-4 space-y-3.5">
              {typeEntries.length === 0 ? (
                <EmptyState
                  compact
                  title="No kind data"
                  description="Ingest a transcript to populate action kinds."
                />
              ) : (
                typeEntries.map(([type, count]) => {
                  const pct = Math.round((count / totalActions) * 100);
                  const barColor = actionTypeBarClass(type);

                  return (
                    <div key={type} className="space-y-1.5 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <ActionBadge type={type} />
                        <span className="font-mono text-muted-foreground text-sm shrink-0">
                          <span className="text-foreground font-semibold">
                            {count}
                          </span>{" "}
                          ({pct}%)
                        </span>
                      </div>
                      <div
                        className="h-1.5 w-full bg-background rounded-full overflow-hidden border border-border"
                        role="meter"
                        aria-label={`${type} ${pct}%`}
                        aria-valuenow={pct}
                        aria-valuemin={0}
                        aria-valuemax={100}
                      >
                        <div
                          className={`h-full ${barColor} rounded-full transition-[width] duration-200`}
                          style={{ width: `${Math.max(pct, 2)}%` }}
                        />
                      </div>
                    </div>
                  );
                })
              )}
            </CardContent>
          </Card>
        </div>
      )}

      {/* Per-Tool Breakdown */}
      {toolBreakdown.length > 0 && (
        <Card>
          <CardHeader className="flex-row items-center justify-between space-y-0 pb-0">
            <CardTitle className="flex items-center gap-2">
              <Wrench className="size-4 text-primary" aria-hidden />
              Per-Tool Breakdown
            </CardTitle>
            <Badge variant="secondary" className="font-mono">
              {recentSpans.length} spans sampled
            </Badge>
          </CardHeader>
          <CardContent className="pt-4 overflow-x-auto">
            <table className="w-full text-xs font-mono">
              <thead>
                <tr className="border-b border-border text-left text-muted-foreground">
                  <th className="py-1.5 pr-3">Tool</th>
                  <th className="py-1.5 pr-3 w-40">Calls</th>
                  <th className="py-1.5 pr-3">Read tok</th>
                  <th className="py-1.5 pr-3">Write tok</th>
                  <th className="py-1.5 pr-3">Avg latency</th>
                  <th className="py-1.5">Errors</th>
                </tr>
              </thead>
              <tbody>
                {toolBreakdown.map((t) => {
                  const pct = Math.max(4, Math.round((t.calls / maxToolCalls) * 100));
                  return (
                    <tr key={t.tool} className="border-b border-border-subtle">
                      <td className="py-2 pr-3 text-foreground font-medium">{t.tool}</td>
                      <td className="py-2 pr-3">
                        <div className="flex items-center gap-2">
                          <span className="w-7 text-right tabular-nums text-foreground">
                            {t.calls}
                          </span>
                          <div className="flex-1 h-1.5 rounded-full bg-background border border-border overflow-hidden">
                            <div
                              className="h-full bg-primary rounded-full"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>
                      </td>
                      <td className="py-2 pr-3 tabular-nums">{t.readTokens.toLocaleString()}</td>
                      <td className="py-2 pr-3 tabular-nums">{t.writeTokens.toLocaleString()}</td>
                      <td className="py-2 pr-3 tabular-nums">{t.avgLatencyMs.toFixed(1)} ms</td>
                      <td className="py-2">
                        {t.errorCount > 0 ? (
                          <Badge variant="danger">{t.errorCount}</Badge>
                        ) : (
                          <span className="text-muted-foreground">0</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}

      {recentSpans.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Recent Observability Spans</CardTitle>
          </CardHeader>
          <CardContent className="overflow-x-auto">
            <table className="w-full text-xs font-mono">
              <thead>
                <tr className="border-b border-border text-left text-muted-foreground">
                  <th className="py-1.5 pr-3">Tool</th>
                  <th className="py-1.5 pr-3">Latency</th>
                  <th className="py-1.5 pr-3">Rows</th>
                  <th className="py-1.5 pr-3">Write tok</th>
                  <th className="py-1.5 pr-3">Read tok</th>
                  <th className="py-1.5">Status</th>
                </tr>
              </thead>
              <tbody>
                {recentSpans.slice(0, 15).map((sp) => (
                  <tr key={sp.span_id} className="border-b border-border-subtle">
                    <td className="py-1.5 pr-3 text-foreground">{sp.tool}</td>
                    <td className="py-1.5 pr-3 tabular-nums">{sp.latency_ms.toFixed(1)} ms</td>
                    <td className="py-1.5 pr-3 tabular-nums">{sp.rows_returned}</td>
                    <td className="py-1.5 pr-3 tabular-nums">{sp.write_tokens}</td>
                    <td className="py-1.5 pr-3 tabular-nums">{sp.read_tokens}</td>
                    <td className="py-1.5">
                      {sp.error ? (
                        <Badge variant="danger" title={sp.error}>
                          error
                        </Badge>
                      ) : (
                        <Badge variant="success">ok</Badge>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}
    </div>
  );
};
