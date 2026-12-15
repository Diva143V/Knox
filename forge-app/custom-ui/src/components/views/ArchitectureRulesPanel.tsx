import React, { useEffect, useMemo, useState } from 'react';
import {
  GitPullRequest,
  Layers,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
} from 'lucide-react';
import type { KnoxCapabilities } from '../../../../src/domain/authPolicy';
import type {
  GuardrailCheckResult,
  KnoxDecision,
} from '../../../../src/domain/types';
import type { CheckDiffResult, KnoxUiPort } from '../../services/port';
import type { ToastVariant } from '../layout/shellState';
import { useOptionalKnoxWorkspace } from '../../context/KnoxWorkspace';
import { DEFAULT_PERMISSIVE_CAPABILITIES } from '../../lib/capabilities';
import { parseCommaList } from '../../lib/parseCommaList';

export const FRAMEWORK_PACK_OPTIONS = [
  { value: 'atlassian-forge', label: 'Atlassian Forge' },
  { value: 'react-ts', label: 'React + TypeScript' },
  { value: 'rust-tauri', label: 'Rust + Tauri' },
  { value: 'security-auth', label: 'Security & Auth' },
] as const;

export interface CheckDiffFormInput {
  projectKey: string;
  diff: string;
  repositorySlug?: string;
  prNumber?: string;
  commitSha?: string;
}

export async function checkGuardrailsAction(
  port: KnoxUiPort,
  projectKey: string,
  filesRaw: string,
  intent: string,
): Promise<GuardrailCheckResult> {
  const files = parseCommaList(filesRaw);
  if (files.length === 0) {
    throw new Error('Enter at least one file path or glob to check.');
  }
  return port.checkGuardrails(projectKey, files, intent.trim());
}

export async function applyFrameworkPackAction(
  port: KnoxUiPort,
  projectKey: string,
  pack: string,
): Promise<KnoxDecision[]> {
  return port.applyFrameworkPack(projectKey, pack);
}

export async function checkDiffAction(
  port: KnoxUiPort,
  input: CheckDiffFormInput,
): Promise<CheckDiffResult> {
  if (!input.diff.trim()) {
    throw new Error('Paste a unified git diff to evaluate.');
  }
  const parsedPr =
    input.prNumber && input.prNumber.trim() !== ''
      ? Number.parseInt(input.prNumber.trim(), 10)
      : undefined;
  return port.checkDiff({
    projectKey: input.projectKey,
    diff: input.diff,
    repositorySlug: input.repositorySlug?.trim() || undefined,
    prNumber: Number.isFinite(parsedPr) ? parsedPr : undefined,
    commitSha: input.commitSha?.trim() || undefined,
  });
}

export interface ArchitectureRulesPanelProps {
  port?: KnoxUiPort;
  projectKey?: string;
  decisions?: KnoxDecision[];
  capabilities?: KnoxCapabilities;
  onRefresh?: () => void;
  onSelectDecision?: (decisionId: string) => void;
  onToast?: (message: string, variant?: ToastVariant) => void;
  onError?: (message: string | null) => void;
}

export const ArchitectureRulesPanel: React.FC<ArchitectureRulesPanelProps> = ({
  port: portProp,
  projectKey: projectKeyProp,
  decisions: decisionsProp,
  capabilities: capabilitiesProp,
  onRefresh: onRefreshProp,
  onSelectDecision,
  onToast: onToastProp,
  onError,
}) => {
  const workspace = useOptionalKnoxWorkspace();
  const port = portProp ?? workspace?.port;
  if (!port) {
    throw new Error('ArchitectureRulesPanel requires a KnoxWorkspaceProvider or port prop');
  }
  const projectKey = projectKeyProp ?? workspace?.projectKey ?? '';
  const decisions = decisionsProp ?? workspace?.decisions ?? [];
  const caps = capabilitiesProp ?? workspace?.effectiveCapabilities ?? DEFAULT_PERMISSIVE_CAPABILITIES;
  const onRefresh = onRefreshProp ?? (workspace ? () => void workspace.refresh() : undefined);
  const onToast = onToastProp ?? workspace?.showToast;

  const [checkFilesInput, setCheckFilesInput] = useState('src/adapters/forgeJiraAdapter.ts');
  const [checkIntent, setCheckIntent] = useState('');
  const [guardrailResult, setGuardrailResult] = useState<GuardrailCheckResult | null>(null);
  const [selectedPack, setSelectedPack] = useState<string>(FRAMEWORK_PACK_OPTIONS[0].value);
  const [waiveDecisionId, setWaiveDecisionId] = useState<string>('');
  const [waiveReason, setWaiveReason] = useState('');
  const [guardrailBusy, setGuardrailBusy] = useState(false);

  const [repositorySlug, setRepositorySlug] = useState('');
  const [prNumberInput, setPrNumberInput] = useState('');
  const [commitShaInput, setCommitShaInput] = useState('');
  const [diffInput, setDiffInput] = useState('');
  const [diffResult, setDiffResult] = useState<CheckDiffResult | null>(null);
  const [diffBusy, setDiffBusy] = useState(false);

  const activeGuardrails = useMemo(
    () => decisions.filter((d) => d.kind === 'guardrail' && d.isCurrent),
    [decisions],
  );

  useEffect(() => {
    if (!waiveDecisionId && activeGuardrails.length > 0) {
      setWaiveDecisionId(activeGuardrails[0]!.id);
    }
  }, [activeGuardrails, waiveDecisionId]);

  const handleCheckGuardrails = async (e: React.FormEvent) => {
    e.preventDefault();
    setGuardrailBusy(true);
    onError?.(null);
    try {
      const res = await checkGuardrailsAction(port, projectKey, checkFilesInput, checkIntent);
      setGuardrailResult(res);
    } catch (err) {
      onError?.(err instanceof Error ? err.message : 'Guardrail check failed');
    } finally {
      setGuardrailBusy(false);
    }
  };

  const handleApplyPack = async () => {
    setGuardrailBusy(true);
    onError?.(null);
    try {
      const added = await applyFrameworkPackAction(port, projectKey, selectedPack);
      onToast?.(`Applied ${selectedPack} pack (${added.length} guardrails)`, 'success');
      onRefresh?.();
    } catch (err) {
      onError?.(err instanceof Error ? err.message : 'Failed to apply framework pack');
    } finally {
      setGuardrailBusy(false);
    }
  };

  const handleWaiveGuardrail = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!caps.canWaiveGuardrails) return;
    if (!waiveDecisionId || !waiveReason.trim()) {
      onError?.('Select a guardrail and enter a waive reason.');
      return;
    }
    setGuardrailBusy(true);
    onError?.(null);
    try {
      await port.waiveGuardrail({
        projectKey,
        decisionId: waiveDecisionId,
        waiveReason: waiveReason.trim(),
      });
      setWaiveReason('');
      onToast?.('Guardrail waived and recorded in Knox memory', 'success');
      onRefresh?.();
    } catch (err) {
      onError?.(err instanceof Error ? err.message : 'Failed to waive guardrail');
    } finally {
      setGuardrailBusy(false);
    }
  };

  const handleCheckDiff = async (e: React.FormEvent) => {
    e.preventDefault();
    setDiffBusy(true);
    onError?.(null);
    try {
      const res = await checkDiffAction(port, {
        projectKey,
        diff: diffInput,
        repositorySlug,
        prNumber: prNumberInput,
        commitSha: commitShaInput,
      });
      setDiffResult(res);
    } catch (err) {
      onError?.(err instanceof Error ? err.message : 'PR / Diff guardrail evaluation failed');
    } finally {
      setDiffBusy(false);
    }
  };

  return (
    <>
      <section className="grid gap-5 lg:grid-cols-2">
        <div className="rounded-lg border border-[var(--border)] bg-[var(--card)] p-5 space-y-4">
          <h2 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[var(--foreground)]">
            <ShieldAlert className="size-4 text-[var(--primary)]" aria-hidden />
            <span>Guardrail Check</span>
          </h2>
          <form onSubmit={(e) => void handleCheckGuardrails(e)} className="space-y-3">
            <input
              type="text"
              aria-label="Files to check"
              value={checkFilesInput}
              onChange={(e) => setCheckFilesInput(e.target.value)}
              placeholder="Comma-separated file paths (e.g. src/adapters/forgeJiraAdapter.ts)"
              className="h-9 w-full rounded-md border border-[var(--border)] bg-[var(--background)] px-3 font-mono text-xs text-[var(--foreground)]"
            />
            <input
              type="text"
              aria-label="Change intent"
              value={checkIntent}
              onChange={(e) => setCheckIntent(e.target.value)}
              placeholder="Planned change intent (optional)"
              className="h-9 w-full rounded-md border border-[var(--border)] bg-[var(--background)] px-3 text-xs text-[var(--foreground)]"
            />
            <button
              type="submit"
              disabled={guardrailBusy}
              className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--background)] px-3.5 text-xs font-medium text-[var(--foreground)] hover:border-[var(--primary)] disabled:opacity-50"
            >
              <ShieldCheck className="size-3.5" aria-hidden />
              <span>Run Guardrail Check</span>
            </button>
          </form>

          {guardrailResult && (
            <div className="space-y-2">
              <div
                className={`rounded-md border px-3 py-2 text-xs ${
                  guardrailResult.passed
                    ? 'border-[#44a282]/40 bg-[rgba(68,162,130,0.12)] text-[#56d364]'
                    : 'border-[#e5566f]/40 bg-[rgba(229,86,111,0.12)] text-[#f47067]'
                }`}
              >
                {guardrailResult.passed
                  ? `Passed (${guardrailResult.findings.length} advisories)`
                  : `Blocked (${guardrailResult.findings.length} findings)`}
              </div>
              {guardrailResult.findings.map((f) => (
                <div
                  key={f.decision.id}
                  className="flex items-start justify-between gap-2 rounded-md border border-[var(--border)] bg-[var(--background)] p-2.5 text-xs"
                >
                  <div>
                    <div className="font-medium text-[var(--foreground)]">
                      [{f.severity}] {f.decision.summary}
                    </div>
                    <div className="mt-0.5 text-[11px] text-[var(--muted-foreground)]">{f.reason}</div>
                  </div>
                  {onSelectDecision && (
                    <button
                      type="button"
                      onClick={() => onSelectDecision(f.decision.id)}
                      className="shrink-0 cursor-pointer text-[11px] text-[var(--primary)] underline"
                    >
                      Inspect
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-lg border border-[var(--border)] bg-[var(--card)] p-5 space-y-5">
          <div className="space-y-3">
            <h2 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[var(--foreground)]">
              <Layers className="size-4 text-[var(--primary)]" aria-hidden />
              <span>Apply Framework Pack</span>
            </h2>
            <div className="flex flex-wrap gap-2">
              <select
                aria-label="Framework pack"
                value={selectedPack}
                onChange={(e) => setSelectedPack(e.target.value)}
                className="h-9 flex-1 rounded-md border border-[var(--border)] bg-[var(--background)] px-2.5 text-xs text-[var(--foreground)]"
              >
                {FRAMEWORK_PACK_OPTIONS.map((pack) => (
                  <option key={pack.value} value={pack.value}>
                    {pack.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => void handleApplyPack()}
                disabled={guardrailBusy || !caps.canMutateDecisions}
                className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--background)] px-3.5 text-xs font-medium text-[var(--foreground)] hover:border-[var(--primary)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Layers className="size-3.5" aria-hidden />
                <span>Apply Pack</span>
              </button>
            </div>
          </div>

          <form onSubmit={(e) => void handleWaiveGuardrail(e)} className="space-y-3 border-t border-[var(--border)] pt-4">
            <h3 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[var(--foreground)]">
              <ShieldOff className="size-4 text-[#e3b341]" aria-hidden />
              <span>Approve Rule Exception</span>
            </h3>
            <select
              aria-label="Rule for exception"
              value={waiveDecisionId}
              onChange={(e) => setWaiveDecisionId(e.target.value)}
              className="h-9 w-full rounded-md border border-[var(--border)] bg-[var(--background)] px-2.5 text-xs text-[var(--foreground)]"
            >
              {activeGuardrails.length === 0 ? (
                <option value="">No active rules</option>
              ) : (
                activeGuardrails.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.summary}
                  </option>
                ))
              )}
            </select>
            <input
              type="text"
              aria-label="Exception justification"
              value={waiveReason}
              onChange={(e) => setWaiveReason(e.target.value)}
              placeholder="Justification for approving this exception…"
              className="h-9 w-full rounded-md border border-[var(--border)] bg-[var(--background)] px-3 text-xs text-[var(--foreground)]"
            />
            <button
              type="submit"
              disabled={guardrailBusy || !waiveDecisionId || !caps.canWaiveGuardrails}
              className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-md border border-[#d9a441]/40 bg-[rgba(217,164,65,0.14)] px-3.5 text-xs font-medium text-[#e3b341] hover:opacity-90 disabled:opacity-50"
            >
              <ShieldOff className="size-3.5" aria-hidden />
              <span>Approve Exception</span>
            </button>
          </form>
        </div>
      </section>

      <section className="rounded-lg border border-[var(--border)] bg-[var(--card)] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[var(--foreground)]">
            <GitPullRequest className="size-4 text-[var(--primary)]" aria-hidden />
            <span>PR / Diff Guardrail Evaluator</span>
          </h2>
          <span className="font-mono text-[11px] text-[var(--muted-foreground)]">
            Evaluates unified git diff against active guardrails
          </span>
        </div>

        <form onSubmit={(e) => void handleCheckDiff(e)} className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-3">
            <input
              type="text"
              aria-label="Repository slug"
              value={repositorySlug}
              onChange={(e) => setRepositorySlug(e.target.value)}
              placeholder="Repository slug (owner/repo)"
              className="h-9 rounded-md border border-[var(--border)] bg-[var(--background)] px-3 font-mono text-xs text-[var(--foreground)]"
            />
            <input
              type="text"
              aria-label="PR number"
              value={prNumberInput}
              onChange={(e) => setPrNumberInput(e.target.value)}
              placeholder="PR number (optional)"
              className="h-9 rounded-md border border-[var(--border)] bg-[var(--background)] px-3 font-mono text-xs text-[var(--foreground)]"
            />
            <input
              type="text"
              aria-label="Commit SHA"
              value={commitShaInput}
              onChange={(e) => setCommitShaInput(e.target.value)}
              placeholder="Commit SHA (optional)"
              className="h-9 rounded-md border border-[var(--border)] bg-[var(--background)] px-3 font-mono text-xs text-[var(--foreground)]"
            />
          </div>

          <textarea
            rows={5}
            aria-label="Unified git diff"
            value={diffInput}
            onChange={(e) => setDiffInput(e.target.value)}
            placeholder="Paste unified git diff (e.g. +++ b/src/adapters/forgeJiraAdapter.ts)…"
            className="w-full rounded-md border border-[var(--border)] bg-[var(--background)] p-3 font-mono text-xs text-[var(--foreground)]"
          />

          <button
            type="submit"
            disabled={diffBusy}
            className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-md bg-[var(--primary)] px-4 text-xs font-medium text-white hover:opacity-90 disabled:opacity-50"
          >
            <GitPullRequest className="size-3.5" aria-hidden />
            <span>{diffBusy ? 'Evaluating Diff…' : 'Evaluate PR / Diff'}</span>
          </button>
        </form>

        {diffResult && (
          <div className="space-y-2.5">
            <div
              className={`flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs ${
                diffResult.passed
                  ? 'border-[#44a282]/40 bg-[rgba(68,162,130,0.12)] text-[#56d364]'
                  : 'border-[#e5566f]/40 bg-[rgba(229,86,111,0.12)] text-[#f47067]'
              }`}
            >
              <span>
                {diffResult.passed
                  ? `Passed (${diffResult.findings.length} advisories)`
                  : `Blocked (${diffResult.findings.length} findings)`}
              </span>
              <span className="font-mono text-[11px]">
                {diffResult.parsedFiles.length} parsed file{diffResult.parsedFiles.length === 1 ? '' : 's'}
              </span>
            </div>
            {diffResult.findings.map((f) => (
              <div
                key={f.decision.id}
                className="flex items-start justify-between gap-2 rounded-md border border-[var(--border)] bg-[var(--background)] p-2.5 text-xs"
              >
                <div>
                  <div className="font-medium text-[var(--foreground)]">
                    [{f.severity}] {f.decision.summary}
                  </div>
                  <div className="mt-0.5 text-[11px] text-[var(--muted-foreground)]">{f.reason}</div>
                </div>
                {onSelectDecision && (
                  <button
                    type="button"
                    onClick={() => onSelectDecision(f.decision.id)}
                    className="shrink-0 cursor-pointer text-[11px] text-[var(--primary)] underline"
                  >
                    Inspect
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    </>
  );
};
