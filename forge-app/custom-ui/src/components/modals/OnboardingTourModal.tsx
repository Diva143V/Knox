import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Database,
  Network,
  PlugZap,
  ShieldAlert,
  Sparkles,
  Users,
  X,
} from 'lucide-react';
import type { CapabilitySet } from '../../../../src/domain/types';
import { setOnboardingCompleted } from '../../lib/preferences';
import type { KnoxUiPort } from '../../services/port';
import type { ToastVariant, ViewId } from '../layout/shellState';

export interface OnboardingStepDef {
  id: string;
  title: string;
  badge: string;
  description: string;
  highlights: string[];
  targetView: ViewId;
}

export const ONBOARDING_STEPS: readonly OnboardingStepDef[] = [
  {
    id: 'graph',
    title: 'Decision Graph & Lineage',
    badge: '@xyflow/react + ActionDetail',
    description:
      'Explore architectural decisions, doubts, and file impacts in Cards or Cosmos mode with causal lineage edges.',
    highlights: [
      'Click any decision node to inspect rationale, rejected alternatives, and linked files.',
      'Toggle Current Only to focus on active truths or view full historical supersession.',
    ],
    targetView: 'graph',
  },
  {
    id: 'guardrails',
    title: 'Guardrails & Issue-Scoped Waivers',
    badge: 'jira:issuePanel + AuthorizationPolicy',
    description:
      'Enforce architectural constraints directly on Jira issues and PRs with role-based waiver governance.',
    highlights: [
      'View matching guardrails and open doubts inside every Jira Issue Panel.',
      'Authorized guardrail owners and admins can issue audited, issue-scoped waivers.',
    ],
    targetView: 'stats',
  },
  {
    id: 'mcp',
    title: 'Rovo Agent & rovo:mcp',
    badge: '13 MCP Tools · Zero-Egress',
    description:
      'Connect Rovo, Antigravity, Claude Code, or Cursor to Knox memory using 13 native Forge MCP tools.',
    highlights: [
      'Share context packs before coding with knox-begin and knox-context.',
      'Zero outbound egress preserves 100% Runs on Atlassian eligibility.',
    ],
    targetView: 'mcp',
  },
  {
    id: 'roster',
    title: 'Jira Roster & 1-Click Ticket Assignment',
    badge: 'Workload-Aware Routing + PR Diff Check',
    description:
      'Map codebase globs to Jira owners, evaluate git diffs against guardrails, and create or reassign tickets in one click.',
    highlights: [
      'Lowest-workload owner suggestions prioritize roster members with fewer open issues.',
      'Paste any unified git diff or connect GitHub webhooks for instant blocker detection.',
    ],
    targetView: 'roster',
  },
] as const;

export interface OnboardingTourModalProps {
  isOpen: boolean;
  projectKey: string;
  bridge: KnoxUiPort;
  isEmptyProject?: boolean;
  initialStep?: number;
  capabilities?: CapabilitySet;
  onClose: () => void;
  onSeeded?: (result: { seededCount: number; alreadySeeded: boolean }) => void;
  onNavigateView?: (view: ViewId) => void;
  onToast?: (message: string, variant?: ToastVariant) => void;
}

export async function seedDemoProjectFromTour(
  bridge: KnoxUiPort,
  projectKey: string,
): Promise<{ seededCount: number; alreadySeeded: boolean }> {
  return bridge.seedDemoData(projectKey);
}

const STEP_ICONS: Record<string, typeof Network> = {
  graph: Network,
  guardrails: ShieldAlert,
  mcp: PlugZap,
  roster: Users,
};

export const OnboardingTourModal: React.FC<OnboardingTourModalProps> = ({
  isOpen,
  projectKey,
  bridge,
  isEmptyProject = false,
  initialStep = 0,
  capabilities,
  onClose,
  onSeeded,
  onNavigateView,
  onToast,
}) => {
  const safeInitial = Math.min(Math.max(0, initialStep), ONBOARDING_STEPS.length - 1);
  const [stepIndex, setStepIndex] = useState(safeInitial);
  const [seeding, setSeeding] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setStepIndex(Math.min(Math.max(0, initialStep), ONBOARDING_STEPS.length - 1));
    }
  }, [isOpen, initialStep]);

  if (!isOpen) return null;

  const step = ONBOARDING_STEPS[stepIndex] ?? ONBOARDING_STEPS[0];
  const StepIcon = STEP_ICONS[step.id] ?? Sparkles;
  const isFirst = stepIndex === 0;
  const isLast = stepIndex === ONBOARDING_STEPS.length - 1;

  const handleFinish = () => {
    setOnboardingCompleted(true);
    onClose();
  };

  const handleSeedDemo = async () => {
    setSeeding(true);
    try {
      const result = await seedDemoProjectFromTour(bridge, projectKey);
      setOnboardingCompleted(true);
      onSeeded?.(result);
      onToast?.(
        result.alreadySeeded
          ? 'Demo project data is already loaded.'
          : `Seeded ${result.seededCount} demo decisions for ${projectKey}.`,
        'success',
      );
      onClose();
    } catch (err) {
      onToast?.(
        err instanceof Error ? err.message : 'Failed to seed demo project.',
        'error',
      );
    } finally {
      setSeeding(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Knox Onboarding Tour"
      onKeyDown={(e) => {
        if (e.key === 'Escape') handleFinish();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) handleFinish();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--overlay)] p-4"
    >
      <div className="flex w-full max-w-lg flex-col overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--popover)] shadow-md">
        <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--card)] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <span className="flex size-7 items-center justify-center rounded-md border border-[var(--primary)]/30 bg-[var(--primary-muted)] text-[var(--primary)]">
              <StepIcon className="size-4" aria-hidden />
            </span>
            <div>
              <div className="font-mono text-[11px] text-[var(--muted-foreground)]">
                Step {stepIndex + 1} of {ONBOARDING_STEPS.length} · {projectKey}
              </div>
              <h2 className="text-sm font-semibold text-[var(--foreground)]">{step.title}</h2>
            </div>
          </div>
          <button
            type="button"
            onClick={handleFinish}
            aria-label="Close onboarding tour"
            className="cursor-pointer rounded-sm p-1 text-[var(--muted-foreground)] transition-colors hover:text-[var(--foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="space-y-4 p-5 text-xs">
          <div className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--card)] px-2.5 py-0.5 font-mono text-[11px] text-[var(--primary)]">
            {step.badge}
          </div>

          <p className="leading-relaxed text-[var(--foreground)]">{step.description}</p>

          <ul className="space-y-2 rounded-md border border-[var(--border)] bg-[var(--card)] p-3">
            {step.highlights.map((item) => (
              <li key={item} className="flex items-start gap-2 text-[var(--muted-foreground)]">
                <Check className="mt-0.5 size-3.5 shrink-0 text-[var(--success)]" aria-hidden />
                <span>{item}</span>
              </li>
            ))}
          </ul>

          {isEmptyProject && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-[var(--primary)]/40 bg-[var(--primary-muted)] p-3">
              <div>
                <p className="font-semibold text-[var(--foreground)]">
                  Empty project detected
                </p>
                <p className="text-[11px] text-[var(--muted-foreground)]">
                  Load realistic decisions, guardrails, and roster owners in one click.
                </p>
              </div>
              <button
                type="button"
                disabled={seeding || !(capabilities?.canMutateDecisions ?? true)}
                onClick={handleSeedDemo}
                className="flex cursor-pointer items-center gap-1.5 rounded-md bg-[var(--primary)] px-3 py-1.5 font-semibold text-[var(--primary-foreground)] transition-colors hover:bg-[var(--primary-hover)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Database className="size-3.5" aria-hidden />
                {seeding ? 'Seeding…' : 'Seed Demo Project'}
              </button>
            </div>
          )}

          <div className="flex items-center justify-center gap-1.5 pt-1">
            {ONBOARDING_STEPS.map((s, idx) => (
              <button
                key={s.id}
                type="button"
                aria-label={`Go to step ${idx + 1}: ${s.title}`}
                onClick={() => setStepIndex(idx)}
                className={`h-1.5 cursor-pointer rounded-full transition-all ${
                  idx === stepIndex
                    ? 'w-6 bg-[var(--primary)]'
                    : 'w-2 bg-[var(--border)] hover:bg-[var(--muted-foreground)]'
                }`}
              />
            ))}
          </div>
        </div>

        <div className="flex items-center justify-between border-t border-[var(--border)] bg-[var(--card)] px-5 py-3 text-xs">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleFinish}
              className="cursor-pointer rounded-md px-2.5 py-1.5 text-[var(--muted-foreground)] transition-colors hover:text-[var(--foreground)]"
            >
              Skip Tour
            </button>
            {onNavigateView && (
              <button
                type="button"
                onClick={() => {
                  onNavigateView(step.targetView);
                  handleFinish();
                }}
                className="cursor-pointer rounded-md border border-[var(--border)] px-2.5 py-1.5 text-[var(--foreground)] transition-colors hover:bg-white/[0.04]"
              >
                Open View
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={isFirst}
              onClick={() => setStepIndex((prev) => Math.max(0, prev - 1))}
              className="flex cursor-pointer items-center gap-1 rounded-md border border-[var(--border)] px-2.5 py-1.5 text-[var(--foreground)] transition-colors hover:bg-white/[0.04] disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ArrowLeft className="size-3.5" aria-hidden />
              Back
            </button>
            {isLast ? (
              <button
                type="button"
                onClick={handleFinish}
                className="flex cursor-pointer items-center gap-1 rounded-md bg-[var(--primary)] px-3 py-1.5 font-semibold text-[var(--primary-foreground)] transition-colors hover:bg-[var(--primary-hover)]"
              >
                <Check className="size-3.5" aria-hidden />
                Get Started
              </button>
            ) : (
              <button
                type="button"
                onClick={() =>
                  setStepIndex((prev) => Math.min(ONBOARDING_STEPS.length - 1, prev + 1))
                }
                className="flex cursor-pointer items-center gap-1 rounded-md bg-[var(--primary)] px-3 py-1.5 font-semibold text-[var(--primary-foreground)] transition-colors hover:bg-[var(--primary-hover)]"
              >
                Next
                <ArrowRight className="size-3.5" aria-hidden />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
