import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ArrowRight,
  ChevronRight,
  CircleHelp,
  FileCode,
  Network,
  PlugZap,
  PlusCircle,
  RefreshCw,
  Search,
  ShieldCheck,
  UploadCloud,
  Users,
} from 'lucide-react';
import type { KnoxCapabilities } from '../../../../src/domain/authPolicy';
import type {
  GuardrailHealth,
  KnowledgeGap,
  KnoxDecision,
  OwnershipCoverage,
  StatusReport,
} from '../../../../src/domain/types';
import type { KnoxUiPort } from '../../services/port';
import type { ViewId } from '../layout/shellState';
import { useOptionalKnoxWorkspace } from '../../context/KnoxWorkspace';
import { buildTrendDays } from './RecentTrendChart';
import { KIND_BADGE_STYLES } from '../../lib/kindStyles';

export interface DashboardViewProps {
  port?: KnoxUiPort;
  projectKey?: string;
  decisions?: KnoxDecision[];
  status?: StatusReport | null;
  isLoading?: boolean;
  capabilities?: KnoxCapabilities;
  onSelectDecision: (decisionId: string) => void;
  onNavigate: (view: ViewId) => void;
  onPromoteGap?: (query: string) => void;
}

export interface AgentShare {
  actor: string;
  count: number;
  share: number;
}

export interface DashboardMetrics {
  latest: KnoxDecision | null;
  openDoubts: KnoxDecision[];
  staleDecisions: KnoxDecision[];
  activeGuardrails: KnoxDecision[];
  recentDecisions: KnoxDecision[];
  weekCount: number;
  totalDecisions: number;
  openSessions: number;
  totalSessions: number;
  rosterCount: number;
  agentShares: AgentShare[];
  uniqueActors: number;
  attentionCount: number;
  lastActivityAt: string | null;
  knowledgeGaps: KnowledgeGap[];
  guardrailHealth: GuardrailHealth;
  ownershipCoverage: OwnershipCoverage;
}

const numberFormat = new Intl.NumberFormat();
const relativeFormat = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });

export function formatAge(iso?: string | null, nowMs: number = Date.now()): string {
  if (!iso) return 'no activity yet';
  const time = new Date(iso).getTime();
  if (Number.isNaN(time)) return 'no activity yet';

  const deltaSeconds = (time - nowMs) / 1000;
  const magnitude = Math.abs(deltaSeconds);
  if (magnitude < 60) return 'just now';
  if (magnitude < 3600) {
    return relativeFormat.format(Math.round(deltaSeconds / 60), 'minute');
  }
  if (magnitude < 86400) {
    return relativeFormat.format(Math.round(deltaSeconds / 3600), 'hour');
  }
  return relativeFormat.format(Math.round(deltaSeconds / 86400), 'day');
}

export function computeDashboardMetrics(
  decisions: KnoxDecision[],
  status: StatusReport | null,
  nowMs: number = Date.now(),
): DashboardMetrics {
  const sorted = [...decisions].sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  );
  const latest = sorted[0] ?? null;
  const openDoubts = sorted.filter((d) => d.kind === 'doubt' && !d.isResolved);
  const staleDecisions = sorted.filter((d) => !d.isCurrent);
  const activeGuardrails = sorted.filter((d) => d.kind === 'guardrail' && d.isCurrent);
  const recentDecisions = sorted.slice(0, 8);

  const weekAgo = nowMs - 7 * 24 * 60 * 60 * 1000;
  const weekCount = sorted.filter(
    (d) => new Date(d.createdAt).getTime() >= weekAgo,
  ).length;

  const totalDecisions = status?.totalDecisions ?? sorted.length;

  const actorMap: Record<string, number> =
    status && Object.keys(status.byActor).length > 0
      ? status.byActor
      : sorted.reduce<Record<string, number>>((acc, d) => {
          acc[d.actor] = (acc[d.actor] ?? 0) + 1;
          return acc;
        }, {});

  const actorEntries = Object.entries(actorMap).sort((a, b) => b[1] - a[1]);
  const denom = Math.max(totalDecisions, 1);
  const agentShares = actorEntries.slice(0, 4).map(([actor, count]) => ({
    actor,
    count,
    share: Math.round((count / denom) * 100),
  }));

  const waivedGuardrailsCount = sorted.filter(
    (d) => d.kind === 'guardrail' && Boolean(d.waivedBy),
  ).length;
  const totalGuardrailsCount = sorted.filter((d) => d.kind === 'guardrail').length;

  return {
    latest,
    openDoubts,
    staleDecisions,
    activeGuardrails,
    recentDecisions,
    weekCount,
    totalDecisions,
    openSessions: status?.openSessions ?? 0,
    totalSessions: status?.totalSessions ?? 0,
    rosterCount: status?.rosterCount ?? 0,
    agentShares,
    uniqueActors: actorEntries.length,
    attentionCount: openDoubts.length + staleDecisions.length,
    lastActivityAt: latest?.createdAt ?? null,
    knowledgeGaps: (status?.knowledgeGaps ?? []).slice(0, 10),
    guardrailHealth: status?.guardrailHealth ?? {
      active: activeGuardrails.length,
      waived: waivedGuardrailsCount,
      total: Math.max(totalGuardrailsCount, activeGuardrails.length + waivedGuardrailsCount),
    },
    ownershipCoverage: status?.ownershipCoverage ?? {
      unownedFiles: [],
      ownerCount: status?.rosterCount ?? 0,
    },
  };
}

const MetricTile: React.FC<{
  label: string;
  value: number | string;
  note: string;
  suffix?: string;
  tone?: 'default' | 'warning';
  onClick: () => void;
}> = ({ label, value, note, suffix, tone = 'default', onClick }) => (
  <button
    type="button"
    onClick={onClick}
    className="flex min-w-0 cursor-pointer flex-col bg-[var(--card)] px-4 py-3.5 text-left transition-colors duration-100 hover:bg-[var(--raised)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[var(--focus-ring)]"
  >
    <span className="flex items-center justify-between gap-1">
      <span className="truncate text-xs text-[var(--muted-foreground)]">{label}</span>
      <ChevronRight className="size-3 shrink-0 text-[var(--muted-foreground)]/60" aria-hidden />
    </span>
    <span className="mt-2 flex items-baseline gap-1.5">
      <span className="font-mono text-2xl leading-none tabular-nums tracking-tight text-[var(--foreground)]">
        {typeof value === 'number' ? numberFormat.format(value) : value}
      </span>
      {suffix && (
        <span className="font-mono text-[11px] text-[var(--muted-foreground)]">{suffix}</span>
      )}
    </span>
    <span
      className={`mt-2 truncate text-[11px] ${
        tone === 'warning' ? 'text-[var(--warning)]' : 'text-[var(--muted-foreground)]'
      }`}
    >
      {note}
    </span>
  </button>
);

const FactCell: React.FC<{ label: string; children: React.ReactNode }> = ({
  label,
  children,
}) => (
  <div className="px-3 py-2.5">
    <dt className="truncate text-[11px] text-[var(--muted-foreground)]">{label}</dt>
    <dd className="mt-1 truncate font-mono text-xs tabular-nums text-[var(--foreground)]">
      {children}
    </dd>
  </div>
);

export const DashboardView: React.FC<DashboardViewProps> = ({
  port: portProp,
  projectKey: projectKeyProp,
  decisions: controlledDecisionsProp,
  status: controlledStatusProp,
  isLoading: controlledLoadingProp,
  capabilities: capabilitiesProp,
  onSelectDecision,
  onNavigate,
  onPromoteGap,
}) => {
  const workspace = useOptionalKnoxWorkspace();
  const port = portProp ?? workspace?.port;
  if (!port) {
    throw new Error('DashboardView requires a KnoxWorkspaceProvider or port prop');
  }
  const projectKey = projectKeyProp ?? workspace?.projectKey ?? '';
  const controlledDecisions = controlledDecisionsProp ?? (workspace ? workspace.decisions : undefined);
  const controlledStatus = controlledStatusProp !== undefined ? controlledStatusProp : workspace?.status;
  const controlledLoading = controlledLoadingProp ?? workspace?.isLoading;
  const capabilities = capabilitiesProp ?? workspace?.effectiveCapabilities;
  const canMutate = capabilities?.canMutateDecisions ?? true;
  const [localDecisions, setLocalDecisions] = useState<KnoxDecision[]>([]);
  const [localStatus, setLocalStatus] = useState<StatusReport | null>(null);
  const [localLoading, setLocalLoading] = useState<boolean>(
    controlledDecisions === undefined || controlledStatus === undefined,
  );
  const [error, setError] = useState<string | null>(null);

  const loadLive = useCallback(async () => {
    if (!projectKey) return;
    setLocalLoading(true);
    setError(null);
    try {
      const [graphData, statusData] = await Promise.all([
        controlledDecisions === undefined ? port.loadProjectGraph(projectKey) : Promise.resolve(null),
        controlledStatus === undefined ? port.getStatusReport(projectKey) : Promise.resolve(null),
      ]);
      if (graphData) setLocalDecisions(graphData.decisions);
      if (statusData) setLocalStatus(statusData);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load dashboard data');
    } finally {
      setLocalLoading(false);
    }
  }, [port, projectKey, controlledDecisions, controlledStatus]);

  useEffect(() => {
    if (controlledDecisions === undefined || controlledStatus === undefined) {
      void loadLive();
    }
  }, [loadLive, controlledDecisions, controlledStatus]);

  const decisions = controlledDecisions ?? localDecisions;
  const status = controlledStatus ?? localStatus;
  const isLoading = controlledLoading ?? localLoading;

  const metrics = useMemo(
    () => computeDashboardMetrics(decisions, status),
    [decisions, status],
  );

  const weekTrend = useMemo(
    () => buildTrendDays(decisions, status?.recentActivityByDay),
    [decisions, status?.recentActivityByDay],
  );

  const peakDay = Math.max(weekTrend.maxCount, 1);
  const midDay = Math.round(peakDay / 2);

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-6xl space-y-5 px-4 py-5 sm:px-6 sm:py-6">
        {/* Header */}
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="truncate text-lg font-semibold tracking-tight text-[var(--foreground)]">
                {projectKey || 'Project'} Knowledge Graph
              </h1>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] px-2 py-0.5 text-[11px] text-[var(--muted-foreground)]">
                <span
                  className={`size-1.5 rounded-full ${
                    isLoading
                      ? 'bg-[var(--warning)]'
                      : status || decisions.length > 0
                        ? 'bg-[var(--success)]'
                        : 'bg-[var(--muted-foreground)]'
                  }`}
                  aria-hidden
                />
                {isLoading ? 'Syncing…' : 'Forge SQL · Live'}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-[var(--muted-foreground)]">
              <span>rovo:mcp</span>
              <span aria-hidden className="text-[var(--border)]">/</span>
              <span>updated {formatAge(metrics.lastActivityAt)}</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void loadLive()}
              disabled={isLoading}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--card)] px-3 py-1.5 text-xs font-medium text-[var(--foreground)] transition-colors hover:bg-[var(--raised)] disabled:opacity-50"
            >
              <RefreshCw className={`size-3.5 ${isLoading ? 'animate-spin' : ''}`} aria-hidden />
              Refresh
            </button>
            <button
              type="button"
              onClick={() => onNavigate('query')}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--card)] px-3 py-1.5 text-xs font-medium text-[var(--foreground)] transition-colors hover:bg-[var(--raised)]"
            >
              <Search className="size-3.5" aria-hidden />
              Query
            </button>
            <button
              type="button"
              onClick={() => onNavigate('graph')}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-[var(--primary)] px-3 py-1.5 text-xs font-semibold text-[var(--primary-foreground)] transition-colors hover:bg-[var(--primary-hover)]"
            >
              <Network className="size-3.5" aria-hidden />
              Open graph
            </button>
          </div>
        </header>

        {error && (
          <div
            role="alert"
            className="rounded-md border border-[#e5566f]/40 bg-[rgba(229,86,111,0.12)] px-3 py-2 text-xs text-[var(--danger)]"
          >
            {error}
          </div>
        )}

        {/* Latest recorded memory hero card */}
        <section
          className="overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--card)]"
          aria-labelledby="latest-memory-heading"
        >
          <div className="flex flex-col lg:flex-row">
            <div className="min-w-0 flex-1 p-4 lg:p-5">
              <div className="flex items-center gap-2 text-[11px] text-[var(--muted-foreground)]">
                <Activity className="size-3.5" aria-hidden />
                <h2 id="latest-memory-heading" className="font-normal">
                  Latest recorded memory
                </h2>
                {metrics.latest && (
                  <>
                    <span aria-hidden className="text-[var(--border)]">/</span>
                    <span className="font-mono">{formatAge(metrics.latest.createdAt)}</span>
                  </>
                )}
              </div>

              {metrics.latest ? (
                <button
                  type="button"
                  onClick={() => onSelectDecision(metrics.latest!.id)}
                  className="group mt-2 block w-full min-w-0 cursor-pointer text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--focus-ring)]"
                >
                  <p className="line-clamp-2 text-base font-semibold leading-snug text-[var(--foreground)] decoration-[var(--border)] underline-offset-4 group-hover:underline">
                    {metrics.latest.summary}
                  </p>
                  <span className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-[var(--muted-foreground)]">
                    <span className="uppercase tracking-[0.06em]">
                      {metrics.latest.kind}
                    </span>
                    <span className="text-[var(--border)]" aria-hidden>/</span>
                    <span>{metrics.latest.actor}</span>
                    {metrics.latest.issueKey && (
                      <>
                        <span className="text-[var(--border)]" aria-hidden>/</span>
                        <span className="text-[var(--primary)]">{metrics.latest.issueKey}</span>
                      </>
                    )}
                    {metrics.latest.commitSha && (
                      <>
                        <span className="text-[var(--border)]" aria-hidden>/</span>
                        <span>{metrics.latest.commitSha.slice(0, 7)}</span>
                      </>
                    )}
                    <span className="text-[var(--muted-foreground)] transition-colors group-hover:text-[var(--foreground)]">
                      Open record →
                    </span>
                  </span>
                </button>
              ) : (
                <div className="mt-2">
                  <p className="text-base font-semibold text-[var(--foreground)]">
                    No memory recorded yet
                  </p>
                  <p className="mt-1 text-xs text-[var(--muted-foreground)]">
                    Connect an agent over Rovo MCP or ingest a transcript to start the graph.
                  </p>
                  <div className="mt-3 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onNavigate('mcp')}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-[var(--primary)] px-3 py-1.5 text-xs font-semibold text-[var(--primary-foreground)] hover:bg-[var(--primary-hover)]"
                    >
                      <PlugZap className="size-3.5" aria-hidden />
                      Connect an agent
                    </button>
                    <button
                      type="button"
                      onClick={() => onNavigate('ingest')}
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--background)] px-3 py-1.5 text-xs font-medium text-[var(--foreground)] hover:bg-[var(--raised)]"
                    >
                      <UploadCloud className="size-3.5" aria-hidden />
                      Ingest transcript
                    </button>
                  </div>
                </div>
              )}
            </div>

            <dl className="grid grid-cols-2 divide-x divide-[var(--rule)] border-t border-[var(--border)] sm:grid-cols-4 lg:w-[24rem] lg:grid-cols-2 lg:border-t-0 lg:border-l">
              <FactCell label="Files">{metrics.latest?.files?.length ?? 0}</FactCell>
              <FactCell label="Symbols">{metrics.latest?.symbols?.length ?? 0}</FactCell>
              <FactCell label="Active guardrails">{metrics.activeGuardrails.length}</FactCell>
              <FactCell label="Significance">
                {metrics.latest?.significance ?? '—'}
              </FactCell>
            </dl>
          </div>
        </section>

        {/* Divided KPI strip */}
        <section
          className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--rule)] lg:grid-cols-4"
          aria-label="Knowledge graph metrics"
        >
          <MetricTile
            label="Total decisions"
            value={metrics.totalDecisions}
            suffix="nodes"
            note={
              metrics.weekCount > 0
                ? `+${numberFormat.format(metrics.weekCount)} in the last 7 days`
                : 'No activity this week · Click to query'
            }
            onClick={() => onNavigate('query')}
          />
          <MetricTile
            label="Sessions"
            value={metrics.totalSessions}
            suffix={metrics.openSessions > 0 ? `${metrics.openSessions} open` : 'recorded'}
            note={`${metrics.uniqueActors} agent${metrics.uniqueActors === 1 ? '' : 's'} contributing`}
            onClick={() => onNavigate('stats')}
          />
          <MetricTile
            label="Roster owners"
            value={metrics.rosterCount}
            suffix="members"
            note="Ownership & ticket routing"
            onClick={() => onNavigate('roster')}
          />
          <MetricTile
            label="Open doubts"
            value={metrics.openDoubts.length}
            suffix={metrics.openDoubts.length > 0 ? 'open' : undefined}
            note={
              metrics.openDoubts.length > 0
                ? 'Needs developer triage'
                : 'Nothing awaiting an answer'
            }
            tone={metrics.openDoubts.length > 0 ? 'warning' : 'default'}
            onClick={() => onNavigate('query')}
          />
        </section>

        {/* 7-day activity + Needs attention */}
        <div className="grid grid-cols-1 items-stretch gap-4 lg:grid-cols-3">
          <section
            className="flex min-w-0 flex-col rounded-lg border border-[var(--border)] bg-[var(--card)] p-4 lg:col-span-2"
            aria-labelledby="activity-heading"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2
                id="activity-heading"
                className="text-xs font-medium text-[var(--muted-foreground)]"
              >
                7-day activity
              </h2>
              <p className="font-mono text-[11px] tabular-nums text-[var(--muted-foreground)]">
                <span className="text-[var(--foreground)]">{weekTrend.total7Days}</span> in 7d
                <span className="mx-1.5 text-[var(--border)]" aria-hidden>/</span>
                <span className="text-[var(--foreground)]">
                  {numberFormat.format(metrics.totalDecisions)}
                </span>{' '}
                total
              </p>
            </div>

            <div className="mt-4 flex flex-1 gap-3">
              <div className="flex w-6 shrink-0 flex-col justify-between pb-9 text-right font-mono text-[11px] tabular-nums text-[var(--muted-foreground)]">
                <span>{peakDay}</span>
                <span>{midDay}</span>
                <span>0</span>
              </div>

              <div className="min-w-0 flex-1">
                <div className="relative h-32">
                  {[0, 0.5, 1].map((ratio) => (
                    <div
                      key={ratio}
                      aria-hidden
                      className={`absolute inset-x-0 border-t ${
                        ratio === 1 ? 'border-[var(--border)]' : 'border-[var(--rule)]'
                      }`}
                      style={{ top: `${ratio * 100}%` }}
                    />
                  ))}

                  <div
                    className="absolute inset-0 flex items-end gap-2"
                    role="img"
                    aria-label={`Daily activity for the last 7 days, total ${weekTrend.total7Days} decisions, busiest day ${peakDay}.`}
                  >
                    {weekTrend.days.map((day) => {
                      const height =
                        day.count > 0
                          ? `${Math.max((day.count / peakDay) * 100, 6)}%`
                          : '2px';
                      return (
                        <div
                          key={day.isoDate}
                          className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1"
                        >
                          <span className="font-mono text-[11px] tabular-nums text-[var(--muted-foreground)]">
                            {day.count}
                          </span>
                          <div
                            className={`w-full rounded-[2px] transition-[height] duration-200 ${
                              day.count === 0
                                ? 'bg-[var(--muted-foreground)]/30'
                                : day.isToday
                                  ? 'bg-[var(--primary)]'
                                  : 'bg-[var(--foreground)]/25'
                            }`}
                            style={{ height }}
                          />
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div className="mt-1.5 flex gap-1 border-t border-[var(--rule)] pt-1.5 sm:gap-2">
                  {weekTrend.days.map((day) => (
                    <div key={day.isoDate} className="min-w-0 flex-1 text-center">
                      <div
                        className={`truncate text-[11px] leading-tight ${
                          day.isToday
                            ? 'text-[var(--foreground)]'
                            : 'text-[var(--muted-foreground)]'
                        }`}
                      >
                        {day.dayName}
                      </div>
                      <div className="truncate font-mono text-[10px] leading-tight text-[var(--muted-foreground)]/70">
                        {day.dateStr}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </section>

          <section
            className="flex min-w-0 flex-col rounded-lg border border-[var(--border)] bg-[var(--card)]"
            aria-labelledby="attention-heading"
          >
            <div className="flex items-center justify-between gap-2 border-b border-[var(--rule)] px-4 py-3">
              <h2
                id="attention-heading"
                className="text-xs font-medium text-[var(--muted-foreground)]"
              >
                Needs attention
              </h2>
              <span className="font-mono text-[11px] tabular-nums text-[var(--muted-foreground)]">
                {metrics.attentionCount}
              </span>
            </div>

            <div className="flex-1 space-y-2 p-3">
              {metrics.openDoubts.slice(0, 3).map((doubt) => (
                <button
                  key={doubt.id}
                  type="button"
                  onClick={() => onSelectDecision(doubt.id)}
                  className="block w-full min-w-0 cursor-pointer rounded-sm px-2 py-1.5 text-left transition-colors hover:bg-white/[0.04] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--focus-ring)]"
                >
                  <span className="flex items-center gap-1.5 font-mono text-[11px] text-[var(--warning)]">
                    <CircleHelp className="size-3 shrink-0" aria-hidden />
                    Open doubt
                  </span>
                  <span className="mt-1 block line-clamp-2 text-xs leading-snug text-[var(--foreground)]">
                    {doubt.summary}
                  </span>
                  <span className="mt-1 block font-mono text-[11px] text-[var(--muted-foreground)]">
                    {doubt.actor} · {formatAge(doubt.createdAt)}
                  </span>
                </button>
              ))}

              {metrics.staleDecisions.length > 0 && (
                <button
                  type="button"
                  onClick={() => onNavigate('query')}
                  className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-sm px-2 py-1.5 text-left transition-colors hover:bg-white/[0.04] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--focus-ring)]"
                >
                  <span className="text-xs text-[var(--foreground)]">Superseded records</span>
                  <span className="font-mono text-[11px] tabular-nums text-[var(--muted-foreground)]">
                    {metrics.staleDecisions.length}
                  </span>
                </button>
              )}

              {metrics.attentionCount === 0 && !isLoading && (
                <div className="space-y-3">
                  <p className="px-2 py-1.5 text-xs leading-relaxed text-[var(--muted-foreground)]">
                    No open doubts, no superseded decisions.
                  </p>

                  {metrics.agentShares.length > 0 && (
                    <div className="border-t border-[var(--rule)] px-2 pt-3">
                      <p className="text-[11px] text-[var(--muted-foreground)]">
                        Written by, all time
                      </p>
                      <ul className="mt-2 space-y-2">
                        {metrics.agentShares.map(({ actor, count, share }) => (
                          <li key={actor} className="min-w-0">
                            <div className="flex items-baseline justify-between gap-2 font-mono text-[11px]">
                              <span className="truncate text-[var(--foreground)]">{actor}</span>
                              <span className="shrink-0 tabular-nums text-[var(--muted-foreground)]">
                                {count} · {share}%
                              </span>
                            </div>
                            <div
                              className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-[var(--background)]"
                              role="meter"
                              aria-label={`${actor} ${share} percent of decisions`}
                              aria-valuenow={share}
                              aria-valuemin={0}
                              aria-valuemax={100}
                            >
                              <div
                                className="h-full bg-[var(--primary)]"
                                style={{ width: `${Math.max(share, 4)}%` }}
                              />
                            </div>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="border-t border-[var(--rule)] p-2">
              <button
                type="button"
                onClick={() => onNavigate('stats')}
                className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-sm px-2 py-1.5 text-xs text-[var(--muted-foreground)] transition-colors hover:bg-[var(--raised)] hover:text-[var(--foreground)]"
              >
                <span className="flex items-center gap-1.5">
                  <ShieldCheck className="size-3.5" aria-hidden />
                  View analytics & guardrails
                </span>
                <ArrowRight className="size-3" aria-hidden />
              </button>
            </div>
          </section>
        </div>

        {/* Guardrail Health, Ownership Coverage & Knowledge Gaps */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          <section className="rounded-lg border border-[var(--border)] bg-[var(--card)] p-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="flex items-center gap-1.5 text-xs font-medium text-[var(--muted-foreground)]">
                <ShieldCheck className="size-3.5 text-[var(--success)]" aria-hidden />
                Guardrail Health
              </h2>
              <span className="font-mono text-[11px] text-[var(--muted-foreground)]">
                {metrics.guardrailHealth.total} total
              </span>
            </div>
            <div className="mt-3 grid grid-cols-3 gap-2 text-center">
              <div className="rounded border border-[var(--rule)] bg-[var(--background)] px-2 py-2">
                <div className="font-mono text-base font-semibold tabular-nums text-[var(--success)]">
                  {metrics.guardrailHealth.active}
                </div>
                <div className="text-[10px] text-[var(--muted-foreground)]">
                  {metrics.guardrailHealth.active} active
                </div>
              </div>
              <div className="rounded border border-[var(--rule)] bg-[var(--background)] px-2 py-2">
                <div className="font-mono text-base font-semibold tabular-nums text-[var(--warning)]">
                  {metrics.guardrailHealth.waived}
                </div>
                <div className="text-[10px] text-[var(--muted-foreground)]">
                  {metrics.guardrailHealth.waived} waived
                </div>
              </div>
              <div className="rounded border border-[var(--rule)] bg-[var(--background)] px-2 py-2">
                <div className="font-mono text-base font-semibold tabular-nums text-[var(--foreground)]">
                  {metrics.guardrailHealth.total}
                </div>
                <div className="text-[10px] text-[var(--muted-foreground)]">total</div>
              </div>
            </div>
          </section>

          <section className="rounded-lg border border-[var(--border)] bg-[var(--card)] p-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="flex items-center gap-1.5 text-xs font-medium text-[var(--muted-foreground)]">
                <Users className="size-3.5 text-[var(--primary)]" aria-hidden />
                Ownership Coverage
              </h2>
              <span className="font-mono text-[11px] text-[var(--muted-foreground)]">
                {metrics.ownershipCoverage.ownerCount} owners
              </span>
            </div>
            <div className="mt-3 space-y-2 text-xs">
              <div className="flex items-center justify-between text-[var(--muted-foreground)]">
                <span>Unowned files</span>
                <span className="font-mono font-semibold tabular-nums text-[var(--foreground)]">
                  {metrics.ownershipCoverage.unownedFiles.length}
                </span>
              </div>
              {metrics.ownershipCoverage.unownedFiles.length === 0 ? (
                <p className="text-[11px] text-[var(--muted-foreground)]">
                  All referenced files have a Roster owner.
                </p>
              ) : (
                <ul className="flex flex-wrap gap-1">
                  {metrics.ownershipCoverage.unownedFiles.slice(0, 4).map((file) => (
                    <li
                      key={file}
                      className="truncate rounded border border-[var(--warning)]/40 bg-[rgba(217,164,65,0.1)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--foreground)]"
                    >
                      {file}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>

          <section className="rounded-lg border border-[var(--border)] bg-[var(--card)] p-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="flex items-center gap-1.5 text-xs font-medium text-[var(--muted-foreground)]">
                <CircleHelp className="size-3.5 text-[var(--warning)]" aria-hidden />
                Knowledge Gaps
              </h2>
              <span className="font-mono text-[11px] text-[var(--muted-foreground)]">
                {metrics.knowledgeGaps.length} gaps
              </span>
            </div>
            {metrics.knowledgeGaps.length === 0 ? (
              <p className="mt-3 text-[11px] text-[var(--muted-foreground)]">
                No unanswered queries logged yet.
              </p>
            ) : (
              <ul className="mt-2.5 space-y-2">
                {metrics.knowledgeGaps.slice(0, 3).map((gap) => (
                  <li
                    key={gap.query}
                    className="flex items-center justify-between gap-2 rounded border border-[var(--rule)] bg-[var(--background)] px-2.5 py-1.5 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[var(--foreground)]">{gap.query}</div>
                      <div className="font-mono text-[10px] text-[var(--muted-foreground)]">
                        {gap.count}× asked
                      </div>
                    </div>
                    {onPromoteGap && (
                      <button
                        type="button"
                        disabled={!canMutate}
                        onClick={() => onPromoteGap(gap.query)}
                        className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded border border-[var(--border)] bg-[var(--card)] px-2 py-0.5 text-[10px] font-medium text-[var(--foreground)] hover:border-[var(--primary)] hover:text-[var(--primary)] disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <PlusCircle className="size-3" aria-hidden />
                        Promote to Doubt / Decision
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        {/* Recent activity ledger */}
        <section
          className="overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--card)]"
          aria-labelledby="ledger-heading"
        >
          <div className="flex items-center justify-between gap-3 border-b border-[var(--rule)] px-4 py-3">
            <div className="flex min-w-0 items-baseline gap-2">
              <h2
                id="ledger-heading"
                className="text-xs font-medium text-[var(--muted-foreground)]"
              >
                Recent activity
              </h2>
              <span className="font-mono text-[11px] tabular-nums text-[var(--muted-foreground)]">
                {metrics.recentDecisions.length} of {numberFormat.format(metrics.totalDecisions)}
              </span>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('query')}
              className="inline-flex cursor-pointer items-center gap-1 rounded-sm px-2 py-1 text-xs text-[var(--muted-foreground)] transition-colors hover:bg-[var(--raised)] hover:text-[var(--foreground)]"
            >
              View all
              <ArrowRight className="size-3" aria-hidden />
            </button>
          </div>

          {metrics.recentDecisions.length === 0 ? (
            <div className="flex flex-col items-center justify-center p-6 text-center">
              <FileCode className="size-5 text-[var(--muted-foreground)]" aria-hidden />
              <p className="mt-2 text-xs font-medium text-[var(--foreground)]">
                No graph decisions yet
              </p>
              <p className="mt-1 text-[11px] text-[var(--muted-foreground)]">
                Import a transcript or connect an agent over Rovo MCP to start building memory.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-[var(--rule)]">
              {metrics.recentDecisions.map((decision) => (
                <button
                  key={decision.id}
                  type="button"
                  onClick={() => onSelectDecision(decision.id)}
                  className="grid w-full cursor-pointer grid-cols-12 items-center gap-2 px-4 py-2.5 text-left text-xs transition-colors hover:bg-[var(--raised)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[var(--focus-ring)]"
                >
                  <span className="col-span-3 truncate font-mono text-[11px] text-[var(--muted-foreground)] sm:col-span-2">
                    {formatAge(decision.createdAt)}
                  </span>
                  <span className="col-span-3 sm:col-span-2">
                    <span
                      className={`inline-block rounded border px-1.5 py-0.5 font-mono text-[10px] uppercase ${KIND_BADGE_STYLES[decision.kind]}`}
                    >
                      {decision.kind}
                    </span>
                  </span>
                  <span className="col-span-6 truncate font-medium text-[var(--foreground)] sm:col-span-5">
                    {decision.summary}
                  </span>
                  <span className="hidden truncate font-mono text-[11px] text-[var(--muted-foreground)] sm:col-span-2 sm:block">
                    {decision.actor}
                  </span>
                  <span className="hidden truncate text-right font-mono text-[11px] text-[var(--muted-foreground)] sm:col-span-1 sm:block">
                    {decision.files[0]?.split('/').pop() ?? '—'}
                  </span>
                </button>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
