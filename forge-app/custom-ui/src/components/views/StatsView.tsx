import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart2,
  FileCode2,
  HelpCircle,
  Layers,
  PlusCircle,
  RefreshCw,
  ShieldCheck,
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
import { RecentTrendChart } from './RecentTrendChart';
import { getKindBadgeStyle } from '../../lib/kindStyles';

export interface StatsViewProps {
  port?: KnoxUiPort;
  projectKey?: string;
  decisions?: KnoxDecision[];
  status?: StatusReport | null;
  isLoading?: boolean;
  capabilities?: KnoxCapabilities;
  onNavigate?: (view: ViewId) => void;
  onPromoteGap?: (query: string) => void;
}

export interface StatsSummary {
  totalDecisions: number;
  currentDecisions: number;
  supersededCount: number;
  supersededPct: number;
  openSessions: number;
  totalSessions: number;
  activeGuardrails: number;
  openDoubts: number;
  actorEntries: Array<{ actor: string; count: number; pct: number }>;
  kindEntries: Array<{ kind: string; count: number; pct: number }>;
  topFiles: Array<{ file: string; count: number }>;
  knowledgeGaps: KnowledgeGap[];
  guardrailHealth: GuardrailHealth;
  ownershipCoverage: OwnershipCoverage;
}

const KIND_BAR_COLORS: Record<string, string> = {
  decide: 'bg-[var(--primary)]',
  guardrail: 'bg-[var(--danger)]',
  doubt: 'bg-[var(--warning)]',
  note: 'bg-[var(--success)]',
};

export function computeStatsSummary(
  decisions: KnoxDecision[],
  status: StatusReport | null,
): StatsSummary {
  const totalDecisions = status?.totalDecisions ?? decisions.length;
  const denom = Math.max(totalDecisions, 1);
  const currentDecisions =
    status?.currentDecisions ?? decisions.filter((d) => d.isCurrent).length;
  const supersededCount =
    status?.supersededCount ?? decisions.filter((d) => !d.isCurrent).length;
  const supersededPct = totalDecisions > 0 ? Math.round((supersededCount / denom) * 100) : 0;

  const actorMap: Record<string, number> =
    status && Object.keys(status.byActor).length > 0
      ? status.byActor
      : decisions.reduce<Record<string, number>>((acc, d) => {
          acc[d.actor] = (acc[d.actor] ?? 0) + 1;
          return acc;
        }, {});

  const kindMap: Record<string, number> =
    status && Object.keys(status.byKind).length > 0
      ? status.byKind
      : decisions.reduce<Record<string, number>>((acc, d) => {
          acc[d.kind] = (acc[d.kind] ?? 0) + 1;
          return acc;
        }, {});

  const fileCounts: Record<string, number> = {};
  if (status && status.topFiles.length > 0) {
    for (const entry of status.topFiles) {
      fileCounts[entry.file] = entry.count;
    }
  } else {
    for (const d of decisions) {
      for (const f of d.files) {
        fileCounts[f] = (fileCounts[f] ?? 0) + 1;
      }
    }
  }

  const actorEntries = Object.entries(actorMap)
    .sort((a, b) => b[1] - a[1])
    .map(([actor, count]) => ({
      actor,
      count,
      pct: Math.round((count / denom) * 100),
    }));

  const kindEntries = Object.entries(kindMap)
    .sort((a, b) => b[1] - a[1])
    .map(([kind, count]) => ({
      kind,
      count,
      pct: Math.round((count / denom) * 100),
    }));

  const topFiles = Object.entries(fileCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([file, count]) => ({ file, count }));

  const activeGuardrailsCount =
    status?.activeGuardrails ??
    decisions.filter((d) => d.kind === 'guardrail' && d.isCurrent).length;
  const waivedGuardrailsCount = decisions.filter(
    (d) => d.kind === 'guardrail' && Boolean(d.waivedBy),
  ).length;
  const totalGuardrailsCount = decisions.filter((d) => d.kind === 'guardrail').length;

  return {
    totalDecisions,
    currentDecisions,
    supersededCount,
    supersededPct,
    openSessions: status?.openSessions ?? 0,
    totalSessions: status?.totalSessions ?? 0,
    activeGuardrails: activeGuardrailsCount,
    openDoubts:
      status?.openDoubts ??
      decisions.filter((d) => d.kind === 'doubt' && !d.isResolved).length,
    actorEntries,
    kindEntries,
    topFiles,
    knowledgeGaps: (status?.knowledgeGaps ?? []).slice(0, 10),
    guardrailHealth: status?.guardrailHealth ?? {
      active: activeGuardrailsCount,
      waived: waivedGuardrailsCount,
      total: Math.max(totalGuardrailsCount, activeGuardrailsCount + waivedGuardrailsCount),
    },
    ownershipCoverage: status?.ownershipCoverage ?? {
      unownedFiles: [],
      ownerCount: status?.rosterCount ?? 0,
    },
  };
}

const KpiTile: React.FC<{
  title: string;
  value: number;
  subtitle: string;
  icon: React.ReactNode;
  badge?: string;
}> = ({ title, value, subtitle, icon, badge }) => (
  <div className="rounded-lg border border-[var(--border)] bg-[var(--card)] p-4">
    <div className="flex items-center justify-between gap-2">
      <span className="text-xs font-medium text-[var(--muted-foreground)]">{title}</span>
      {icon}
    </div>
    <div className="mt-2 flex items-baseline gap-2">
      <span className="font-mono text-2xl font-semibold tabular-nums text-[var(--foreground)]">
        {value.toLocaleString()}
      </span>
      {badge && (
        <span className="rounded border border-[#d9a441]/40 bg-[rgba(217,164,65,0.14)] px-1.5 py-0.5 font-mono text-[10px] text-[#e3b341]">
          {badge}
        </span>
      )}
    </div>
    <p className="mt-1 text-[11px] text-[var(--muted-foreground)]">{subtitle}</p>
  </div>
);

export const StatsView: React.FC<StatsViewProps> = ({
  port: portProp,
  projectKey: projectKeyProp,
  decisions: controlledDecisionsProp,
  status: controlledStatusProp,
  isLoading: controlledLoadingProp,
  capabilities: capabilitiesProp,
  onNavigate,
  onPromoteGap,
}) => {
  const workspace = useOptionalKnoxWorkspace();
  const port = portProp ?? workspace?.port;
  if (!port) {
    throw new Error('StatsView requires a KnoxWorkspaceProvider or port prop');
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
      setError(err instanceof Error ? err.message : 'Failed to load analytics');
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

  const summary = useMemo(
    () => computeStatsSummary(decisions, status),
    [decisions, status],
  );

  const hasDistribution =
    summary.actorEntries.length > 0 || summary.kindEntries.length > 0;

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-7xl space-y-5 p-5 sm:p-6">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <BarChart2 className="mt-0.5 size-5 text-[var(--primary)]" aria-hidden />
            <div>
              <h1 className="text-base font-semibold tracking-tight text-[var(--foreground)]">
                Metrics &amp; Graph Health
              </h1>
              <p className="text-xs text-[var(--muted-foreground)]">
                Aggregate decision metrics, agent volume, kind distribution, and 7-day velocity.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void loadLive()}
            disabled={isLoading}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--card)] px-3 py-1.5 text-xs font-medium text-[var(--foreground)] transition-colors hover:bg-[var(--raised)] disabled:opacity-50"
          >
            <RefreshCw className={`size-3.5 ${isLoading ? 'animate-spin' : ''}`} aria-hidden />
            Refresh
          </button>
        </header>

        {error && (
          <div
            role="alert"
            className="rounded-md border border-[#e5566f]/40 bg-[rgba(229,86,111,0.12)] px-3 py-2 text-xs text-[var(--danger)]"
          >
            {error}
          </div>
        )}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <KpiTile
            title="Total Decisions"
            value={summary.totalDecisions}
            subtitle={`${summary.currentDecisions} current in graph`}
            icon={<Activity className="size-4 text-[var(--primary)]" aria-hidden />}
          />
          <KpiTile
            title="Active Sessions"
            value={summary.totalSessions}
            subtitle={`${summary.openSessions} currently open`}
            icon={<Users className="size-4 text-[var(--plan)]" aria-hidden />}
          />
          <KpiTile
            title="Active Guardrails"
            value={summary.activeGuardrails}
            subtitle={`${summary.openDoubts} open doubts`}
            icon={<ShieldCheck className="size-4 text-[var(--success)]" aria-hidden />}
          />
          <KpiTile
            title="Superseded / Stale"
            value={summary.supersededCount}
            subtitle="Overwritten historical records"
            icon={<AlertTriangle className="size-4 text-[var(--warning)]" aria-hidden />}
            badge={summary.supersededCount > 0 ? `${summary.supersededPct}%` : undefined}
          />
        </div>

        <RecentTrendChart
          decisions={decisions}
          recentActivityByDay={status?.recentActivityByDay}
        />

        {!hasDistribution && !isLoading ? (
          <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-[var(--border)] bg-[var(--card)] p-8 text-center">
            <BarChart2 className="size-6 text-[var(--muted-foreground)]" aria-hidden />
            <p className="mt-2 text-sm font-medium text-[var(--foreground)]">
              No distribution data yet
            </p>
            <p className="mt-1 text-xs text-[var(--muted-foreground)]">
              Ingest a transcript or record agent decisions to populate actor and kind breakdowns.
            </p>
            {onNavigate && (
              <button
                type="button"
                onClick={() => onNavigate('ingest')}
                className="mt-3 cursor-pointer rounded-md bg-[var(--primary)] px-3 py-1.5 text-xs font-semibold text-[var(--primary-foreground)] hover:bg-[var(--primary-hover)]"
              >
                Go to Ingest
              </button>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {/* By Agent */}
            <section className="rounded-lg border border-[var(--border)] bg-[var(--card)]">
              <div className="flex items-center justify-between border-b border-[var(--rule)] px-4 py-3">
                <h2 className="flex items-center gap-2 text-xs font-semibold text-[var(--foreground)]">
                  <Users className="size-4 text-[var(--plan)]" aria-hidden />
                  By Agent
                </h2>
                <span className="rounded border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 font-mono text-[11px] text-[var(--muted-foreground)]">
                  {summary.actorEntries.length} unique
                </span>
              </div>

              <div className="space-y-3.5 p-4">
                {summary.actorEntries.map(({ actor, count, pct }) => (
                  <div key={actor} className="space-y-1.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-mono text-[var(--foreground)]">{actor}</span>
                      <span className="shrink-0 font-mono text-xs text-[var(--muted-foreground)]">
                        <span className="font-semibold text-[var(--foreground)]">{count}</span> (
                        {pct}%)
                      </span>
                    </div>
                    <div
                      className="h-1.5 w-full overflow-hidden rounded-full border border-[var(--border)] bg-[var(--background)]"
                      role="meter"
                      aria-label={`${actor} ${pct}%`}
                      aria-valuenow={pct}
                      aria-valuemin={0}
                      aria-valuemax={100}
                    >
                      <div
                        className="h-full rounded-full bg-[var(--primary)] transition-[width] duration-200"
                        style={{ width: `${Math.max(pct, 2)}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </section>

            {/* By Kind */}
            <section className="rounded-lg border border-[var(--border)] bg-[var(--card)]">
              <div className="flex items-center justify-between border-b border-[var(--rule)] px-4 py-3">
                <h2 className="flex items-center gap-2 text-xs font-semibold text-[var(--foreground)]">
                  <Layers className="size-4 text-[var(--success)]" aria-hidden />
                  By Kind
                </h2>
                <span className="rounded border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 font-mono text-[11px] text-[var(--muted-foreground)]">
                  {summary.kindEntries.length} kinds
                </span>
              </div>

              <div className="space-y-3.5 p-4">
                {summary.kindEntries.map(({ kind, count, pct }) => (
                  <div key={kind} className="space-y-1.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`rounded border px-2 py-0.5 font-mono text-[11px] uppercase ${getKindBadgeStyle(kind)}`}
                      >
                        {kind}
                      </span>
                      <span className="shrink-0 font-mono text-xs text-[var(--muted-foreground)]">
                        <span className="font-semibold text-[var(--foreground)]">{count}</span> (
                        {pct}%)
                      </span>
                    </div>
                    <div
                      className="h-1.5 w-full overflow-hidden rounded-full border border-[var(--border)] bg-[var(--background)]"
                      role="meter"
                      aria-label={`${kind} ${pct}%`}
                      aria-valuenow={pct}
                      aria-valuemin={0}
                      aria-valuemax={100}
                    >
                      <div
                        className={`h-full rounded-full transition-[width] duration-200 ${
                          KIND_BAR_COLORS[kind] ?? 'bg-[var(--primary)]'
                        }`}
                        style={{ width: `${Math.max(pct, 2)}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </section>
          </div>
        )}

        {/* Top Referenced Files */}
        {summary.topFiles.length > 0 && (
          <section className="rounded-lg border border-[var(--border)] bg-[var(--card)]">
            <div className="flex items-center justify-between border-b border-[var(--rule)] px-4 py-3">
              <h2 className="flex items-center gap-2 text-xs font-semibold text-[var(--foreground)]">
                <FileCode2 className="size-4 text-[var(--primary)]" aria-hidden />
                Most Referenced Files
              </h2>
              <span className="font-mono text-[11px] text-[var(--muted-foreground)]">
                top {summary.topFiles.length}
              </span>
            </div>
            <div className="divide-y divide-[var(--rule)]">
              {summary.topFiles.map(({ file, count }) => (
                <div
                  key={file}
                  className="flex items-center justify-between gap-3 px-4 py-2 text-xs"
                >
                  <span className="truncate font-mono text-[var(--foreground)]">{file}</span>
                  <span className="shrink-0 rounded border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 font-mono text-[11px] tabular-nums text-[var(--muted-foreground)]">
                    {count} {count === 1 ? 'decision' : 'decisions'}
                  </span>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Guardrail Health & Ownership Coverage */}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <section className="rounded-lg border border-[var(--border)] bg-[var(--card)]">
            <div className="flex items-center justify-between border-b border-[var(--rule)] px-4 py-3">
              <h2 className="flex items-center gap-2 text-xs font-semibold text-[var(--foreground)]">
                <ShieldCheck className="size-4 text-[var(--success)]" aria-hidden />
                Guardrail Health
              </h2>
              <span className="font-mono text-[11px] text-[var(--muted-foreground)]">
                {summary.guardrailHealth.total} total
              </span>
            </div>
            <div className="grid grid-cols-3 divide-x divide-[var(--rule)] p-4 text-center">
              <div>
                <div className="font-mono text-lg font-semibold tabular-nums text-[var(--success)]">
                  {summary.guardrailHealth.active}
                </div>
                <div className="text-[11px] text-[var(--muted-foreground)]">
                  {summary.guardrailHealth.active} active
                </div>
              </div>
              <div>
                <div className="font-mono text-lg font-semibold tabular-nums text-[var(--warning)]">
                  {summary.guardrailHealth.waived}
                </div>
                <div className="text-[11px] text-[var(--muted-foreground)]">
                  {summary.guardrailHealth.waived} waived
                </div>
              </div>
              <div>
                <div className="font-mono text-lg font-semibold tabular-nums text-[var(--foreground)]">
                  {summary.guardrailHealth.total}
                </div>
                <div className="text-[11px] text-[var(--muted-foreground)]">total</div>
              </div>
            </div>
          </section>

          <section className="rounded-lg border border-[var(--border)] bg-[var(--card)]">
            <div className="flex items-center justify-between border-b border-[var(--rule)] px-4 py-3">
              <h2 className="flex items-center gap-2 text-xs font-semibold text-[var(--foreground)]">
                <Users className="size-4 text-[var(--primary)]" aria-hidden />
                Ownership Coverage
              </h2>
              <span className="font-mono text-[11px] text-[var(--muted-foreground)]">
                {summary.ownershipCoverage.ownerCount} owners
              </span>
            </div>
            <div className="space-y-2 p-4 text-xs">
              <div className="flex items-center justify-between text-[var(--muted-foreground)]">
                <span>Unowned referenced files</span>
                <span className="font-mono font-semibold tabular-nums text-[var(--foreground)]">
                  {summary.ownershipCoverage.unownedFiles.length}
                </span>
              </div>
              {summary.ownershipCoverage.unownedFiles.length === 0 ? (
                <p className="text-[11px] text-[var(--muted-foreground)]">
                  All referenced decision files are covered by a Roster owner.
                </p>
              ) : (
                <ul className="flex flex-wrap gap-1.5">
                  {summary.ownershipCoverage.unownedFiles.slice(0, 8).map((file) => (
                    <li
                      key={file}
                      className="rounded border border-[var(--warning)]/40 bg-[rgba(217,164,65,0.1)] px-2 py-0.5 font-mono text-[11px] text-[var(--foreground)]"
                    >
                      {file}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>
        </div>

        {/* Knowledge Gaps */}
        <section className="rounded-lg border border-[var(--border)] bg-[var(--card)]">
          <div className="flex items-center justify-between border-b border-[var(--rule)] px-4 py-3">
            <h2 className="flex items-center gap-2 text-xs font-semibold text-[var(--foreground)]">
              <HelpCircle className="size-4 text-[var(--warning)]" aria-hidden />
              Knowledge Gaps
            </h2>
            <span className="font-mono text-[11px] text-[var(--muted-foreground)]">
              {summary.knowledgeGaps.length} unanswered
            </span>
          </div>
          {summary.knowledgeGaps.length === 0 ? (
            <p className="px-4 py-4 text-xs text-[var(--muted-foreground)]">
              No unanswered agent queries logged yet.
            </p>
          ) : (
            <div className="divide-y divide-[var(--rule)]">
              {summary.knowledgeGaps.map((gap) => (
                <div
                  key={gap.query}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 text-xs"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="truncate font-medium text-[var(--foreground)]">
                      {gap.query}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-[var(--muted-foreground)]">
                      <span>{gap.count}× asked</span>
                      {gap.emptyReason && <span>· {gap.emptyReason}</span>}
                    </div>
                  </div>
                  {onPromoteGap && (
                    <button
                      type="button"
                      disabled={!canMutate}
                      onClick={() => onPromoteGap(gap.query)}
                      className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded border border-[var(--border)] bg-[var(--background)] px-2.5 py-1 text-[11px] font-medium text-[var(--foreground)] hover:border-[var(--primary)] hover:text-[var(--primary)] disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <PlusCircle className="size-3.5" aria-hidden />
                      Promote to Doubt / Decision
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
