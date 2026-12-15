import React, { useMemo, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Code2,
  Copy,
  Edit3,
  FileCode2,
  GitBranch,
  GitCommit,
  HelpCircle,
  Link2,
  Lock,
  ShieldOff,
  Tag,
  Ticket,
  Trash2,
  UserCheck,
} from 'lucide-react';
import type { KnoxCapabilities } from '../../../../src/domain/authPolicy';
import type {
  CreatedJiraIssue,
  DecisionRelation,
  JiraUserSummary,
  KnoxDecision,
} from '../../../../src/domain/types';
import type { KnoxUiPort } from '../../services/port';
import type { ToastVariant } from '../layout/shellState';
import { useOptionalKnoxWorkspace } from '../../context/KnoxWorkspace';

import { DEFAULT_PERMISSIVE_CAPABILITIES } from '../../lib/capabilities';

export interface ActionDetailProps {
  decision: KnoxDecision;
  allDecisions?: KnoxDecision[];
  relations?: DecisionRelation[];
  projectKey?: string;
  bridge?: KnoxUiPort;
  capabilities?: KnoxCapabilities;
  onSelectDecision: (decisionId: string) => void;
  onOpenEdit: (decision: KnoxDecision) => void;
  onUpdated?: (decision: KnoxDecision) => void;
  onDeleted?: (decisionId: string) => void;
  onTicketCreated?: (ticket: CreatedJiraIssue) => void;
  onToast?: (message: string, variant?: ToastVariant) => void;
}

export async function resolveDoubtAction(
  bridge: KnoxUiPort,
  projectKey: string,
  decisionId: string,
  note: string,
): Promise<KnoxDecision> {
  return bridge.resolveDoubt(projectKey, decisionId, note.trim());
}

export async function waiveGuardrailAction(
  bridge: KnoxUiPort,
  projectKey: string,
  decisionId: string,
  waiveReason: string,
  issueKey?: string,
): Promise<KnoxDecision> {
  return bridge.waiveGuardrail({
    projectKey,
    decisionId,
    waiveReason: waiveReason.trim(),
    issueKey: issueKey?.trim() || undefined,
  });
}

export async function deleteDecisionAction(
  bridge: KnoxUiPort,
  projectKey: string,
  decisionId: string,
): Promise<{ ok: true }> {
  return bridge.deleteDecision(projectKey, decisionId);
}

export async function createAndAssignTicket(
  bridge: KnoxUiPort,
  projectKey: string,
  decisionId: string,
): Promise<CreatedJiraIssue> {
  const suggested = await bridge.suggestAssignee(projectKey, decisionId);
  return bridge.createTicketFromDecision({
    projectKey,
    decisionId,
    assigneeAccountId: suggested?.accountId ?? null,
  });
}

export async function reassignLinkedIssueAction(
  bridge: KnoxUiPort,
  projectKey: string,
  issueKey: string,
  assigneeAccountId: string,
): Promise<{ ok: true }> {
  if (!assigneeAccountId.trim()) {
    throw new Error('Select an assignee to reassign this issue.');
  }
  return bridge.reassignIssue(projectKey, issueKey, assigneeAccountId.trim());
}

export const ActionDetail: React.FC<ActionDetailProps> = ({
  decision,
  allDecisions: allDecisionsProp,
  relations: relationsProp,
  projectKey: projectKeyProp,
  bridge: bridgeProp,
  capabilities: capabilitiesProp,
  onSelectDecision,
  onOpenEdit,
  onUpdated: onUpdatedProp,
  onDeleted: onDeletedProp,
  onTicketCreated: onTicketCreatedProp,
  onToast: onToastProp,
}) => {
  const workspace = useOptionalKnoxWorkspace();
  const allDecisions = allDecisionsProp ?? workspace?.decisions ?? [];
  const relations = relationsProp ?? workspace?.relations ?? [];
  const projectKey = projectKeyProp ?? workspace?.projectKey ?? '';
  const bridge = bridgeProp ?? workspace?.port;
  if (!bridge) {
    throw new Error('ActionDetail requires a KnoxWorkspaceProvider or bridge prop');
  }
  const caps = capabilitiesProp ?? workspace?.effectiveCapabilities ?? DEFAULT_PERMISSIVE_CAPABILITIES;
  const onUpdated = onUpdatedProp ?? (() => void workspace?.refresh());
  const onDeleted = (id: string) => {
    onDeletedProp?.(id);
    void workspace?.refresh();
  };
  const onTicketCreated = onTicketCreatedProp ?? (() => void workspace?.refresh());
  const onToast = onToastProp ?? workspace?.showToast;
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [isResolving, setIsResolving] = useState(false);
  const [resolutionNote, setResolutionNote] = useState('');
  const [isWaiving, setIsWaiving] = useState(false);
  const [waiveReason, setWaiveReason] = useState('');
  const [waiveIssueKey, setWaiveIssueKey] = useState('');
  const [isReassigning, setIsReassigning] = useState(false);
  const [assignableUsers, setAssignableUsers] = useState<JiraUserSummary[]>([]);
  const [reassignAccountId, setReassignAccountId] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const decisionById = useMemo(
    () => new Map(allDecisions.map((d) => [d.id, d])),
    [allDecisions],
  );

  const causalLinks = useMemo(() => {
    const links: Array<{
      id: string;
      direction: 'outgoing' | 'incoming';
      relationType: string;
      target: KnoxDecision;
    }> = [];

    for (const rel of relations) {
      if (rel.sourceId === decision.id) {
        const target = decisionById.get(rel.targetId);
        if (target) {
          links.push({
            id: rel.id,
            direction: 'outgoing',
            relationType: rel.relationType,
            target,
          });
        }
      } else if (rel.targetId === decision.id) {
        const source = decisionById.get(rel.sourceId);
        if (source) {
          links.push({
            id: rel.id,
            direction: 'incoming',
            relationType: rel.relationType,
            target: source,
          });
        }
      }
    }
    return links;
  }, [decision.id, decisionById, relations]);

  const copyText = (value: string, key: string, label: string) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      void navigator.clipboard.writeText(value);
    }
    setCopiedKey(key);
    onToast?.(`Copied ${label}`, 'info');
    setTimeout(() => setCopiedKey(null), 1500);
  };

  const handleResolveSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resolutionNote.trim()) return;
    setBusyAction('resolve');
    try {
      const updated = await resolveDoubtAction(bridge, projectKey, decision.id, resolutionNote);
      onUpdated(updated);
      setIsResolving(false);
      setResolutionNote('');
      onToast?.('Doubt marked as resolved', 'success');
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Failed to resolve doubt', 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleWaiveSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!waiveReason.trim()) return;
    setBusyAction('waive');
    try {
      const updated = await waiveGuardrailAction(
        bridge,
        projectKey,
        decision.id,
        waiveReason,
        waiveIssueKey,
      );
      onUpdated(updated);
      setIsWaiving(false);
      setWaiveReason('');
      setWaiveIssueKey('');
      onToast?.('Guardrail waiver recorded', 'warning');
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Failed to waive guardrail', 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCreateTicket = async () => {
    setBusyAction('ticket');
    try {
      const created = await createAndAssignTicket(bridge, projectKey, decision.id);
      onTicketCreated?.(created);
      onToast?.(
        `Created ${created.key}${created.assigneeAccountId ? ` (assigned)` : ''}`,
        'success',
      );
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Failed to create Jira ticket', 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDelete = async () => {
    setBusyAction('delete');
    try {
      await deleteDecisionAction(bridge, projectKey, decision.id);
      onDeleted(decision.id);
      setConfirmDelete(false);
      onToast?.('Decision deleted', 'info');
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Failed to delete decision', 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleToggleReassign = async () => {
    const next = !isReassigning;
    setIsReassigning(next);
    if (next && assignableUsers.length === 0) {
      try {
        const users = await bridge.searchAssignableUsers(projectKey, '');
        setAssignableUsers(users);
        if (users[0] && !reassignAccountId) {
          setReassignAccountId(users[0].accountId);
        }
      } catch {
        // Best-effort user list load
      }
    }
  };

  const handleReassignSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!decision.issueKey || !reassignAccountId.trim()) return;
    setBusyAction('reassign');
    try {
      await reassignLinkedIssueAction(bridge, projectKey, decision.issueKey, reassignAccountId);
      setIsReassigning(false);
      onToast?.(`Reassigned ${decision.issueKey}`, 'success');
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Failed to reassign Jira issue', 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const isReadOnly =
    !caps.canMutateDecisions &&
    !caps.canWaiveGuardrails &&
    !caps.canDeleteDecisions &&
    !caps.canCreateTicket;

  return (
    <div className="space-y-4 text-xs">
      {/* Quick Action Bar */}
      <div className="flex flex-wrap items-center gap-1.5 border-y border-[var(--border)] py-2.5">
        {(decision.confluencePageId ||
          decision.repositorySlug ||
          decision.tags.includes('source:jira') ||
          decision.tags.includes('source:github')) && (
          <span className="inline-flex items-center gap-1 rounded border border-[#44a282]/40 bg-[rgba(68,162,130,0.12)] px-2 py-0.5 font-mono text-[10px] text-[#56d364]">
            Verified:{' '}
            {decision.confluencePageId
              ? 'Confluence'
              : decision.repositorySlug || decision.tags.includes('source:github')
                ? 'GitHub'
                : 'Jira'}
          </span>
        )}
        {isReadOnly && (
          <span className="inline-flex items-center gap-1 rounded border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 font-mono text-[11px] text-[var(--muted-foreground)]">
            <Lock className="size-3" aria-hidden />
            Read-only ({caps.role})
          </span>
        )}

        {caps.canMutateDecisions && (
          <button
            type="button"
            onClick={() => onOpenEdit(decision)}
            className="flex cursor-pointer items-center gap-1 rounded border border-[var(--border)] bg-[var(--card)] px-2.5 py-1 font-medium text-[var(--foreground)] hover:bg-[var(--muted)]"
          >
            <Edit3 className="size-3.5 text-[var(--primary)]" aria-hidden />
            Edit / Supersede
          </button>
        )}

        {!decision.issueKey && caps.canCreateTicket && (
          <button
            type="button"
            disabled={busyAction !== null || Boolean(decision.issueKey)}
            onClick={handleCreateTicket}
            className="flex cursor-pointer items-center gap-1 rounded bg-[var(--primary)] px-2.5 py-1 font-medium text-[var(--primary-foreground)] hover:bg-[var(--primary-hover)] disabled:opacity-50"
          >
            <Ticket className="size-3.5" aria-hidden />
            {busyAction === 'ticket' ? 'Creating…' : 'Create & Assign Ticket'}
          </button>
        )}

        {decision.issueKey && caps.canCreateTicket && (
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => void handleToggleReassign()}
            className="flex cursor-pointer items-center gap-1 rounded border border-[var(--border)] bg-[var(--card)] px-2.5 py-1 font-medium text-[var(--foreground)] hover:bg-[var(--muted)] disabled:opacity-50"
          >
            <UserCheck className="size-3.5 text-[var(--primary)]" aria-hidden />
            Reassign Linked Issue
          </button>
        )}

        {decision.kind === 'doubt' && !decision.isResolved && caps.canMutateDecisions && (
          <button
            type="button"
            onClick={() => setIsResolving((v) => !v)}
            className="flex cursor-pointer items-center gap-1 rounded border border-[#d9a441]/50 bg-[rgba(217,164,65,0.12)] px-2.5 py-1 font-medium text-[#e3b341] hover:bg-[rgba(217,164,65,0.2)]"
          >
            <HelpCircle className="size-3.5" aria-hidden />
            Resolve Doubt
          </button>
        )}

        {decision.kind === 'guardrail' && !decision.waivedBy && caps.canWaiveGuardrails && (
          <button
            type="button"
            onClick={() => setIsWaiving((v) => !v)}
            className="flex cursor-pointer items-center gap-1 rounded border border-[#e5566f]/50 bg-[rgba(229,86,111,0.12)] px-2.5 py-1 font-medium text-[#f47067] hover:bg-[rgba(229,86,111,0.2)]"
          >
            <ShieldOff className="size-3.5" aria-hidden />
            Approve Exception
          </button>
        )}

        {caps.canDeleteDecisions && (!confirmDelete ? (
          <button
            type="button"
            onClick={() => setConfirmDelete(true)}
            className="ml-auto flex cursor-pointer items-center gap-1 rounded border border-[var(--border)] px-2 py-1 text-[var(--muted-foreground)] hover:border-[var(--danger)]/60 hover:text-[var(--danger)]"
          >
            <Trash2 className="size-3.5" aria-hidden />
            Delete
          </button>
        ) : (
          <div className="ml-auto flex items-center gap-1">
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={handleDelete}
              className="cursor-pointer rounded bg-[var(--danger)] px-2 py-1 font-medium text-white"
            >
              Confirm
            </button>
            <button
              type="button"
              onClick={() => setConfirmDelete(false)}
              className="cursor-pointer rounded border border-[var(--border)] px-2 py-1 text-[var(--muted-foreground)]"
            >
              Cancel
            </button>
          </div>
        ))}
      </div>

      {/* Inline Reassign Linked Issue Form */}
      {isReassigning && decision.issueKey && (
        <form
          onSubmit={handleReassignSubmit}
          className="space-y-2 rounded-md border border-[var(--border)] bg-[var(--card)] p-3"
        >
          <div className="text-overline">Reassign {decision.issueKey}</div>
          {assignableUsers.length > 0 ? (
            <select
              aria-label="Select Jira assignee"
              value={reassignAccountId}
              onChange={(e) => setReassignAccountId(e.target.value)}
              className="h-7 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 text-xs text-[var(--foreground)]"
            >
              {assignableUsers.map((u) => (
                <option key={u.accountId} value={u.accountId}>
                  {u.displayName}
                </option>
              ))}
            </select>
          ) : (
            <input
              type="text"
              aria-label="Assignee account ID"
              value={reassignAccountId}
              onChange={(e) => setReassignAccountId(e.target.value)}
              placeholder="Jira accountId…"
              className="h-7 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono text-xs text-[var(--foreground)]"
            />
          )}
          <div className="flex justify-end gap-1.5">
            <button
              type="button"
              onClick={() => setIsReassigning(false)}
              className="cursor-pointer rounded border border-[var(--border)] px-2.5 py-1 text-[var(--muted-foreground)]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!reassignAccountId.trim() || busyAction !== null}
              className="cursor-pointer rounded bg-[var(--primary)] px-2.5 py-1 font-medium text-[var(--primary-foreground)] disabled:opacity-50"
            >
              {busyAction === 'reassign' ? 'Reassigning…' : 'Confirm Reassign'}
            </button>
          </div>
        </form>
      )}

      {/* Inline Resolve Doubt Form */}
      {isResolving && (
        <form
          onSubmit={handleResolveSubmit}
          className="space-y-2 rounded-md border border-[#d9a441]/40 bg-[rgba(217,164,65,0.08)] p-3"
        >
          <div className="text-overline text-[#e3b341]">Resolve Open Doubt</div>
          <textarea
            rows={2}
            value={resolutionNote}
            onChange={(e) => setResolutionNote(e.target.value)}
            placeholder="Describe how this doubt was verified or resolved…"
            className="w-full rounded border border-[var(--border)] bg-[var(--background)] p-2 text-xs text-[var(--foreground)]"
          />
          <div className="flex justify-end gap-1.5">
            <button
              type="button"
              onClick={() => setIsResolving(false)}
              className="cursor-pointer rounded border border-[var(--border)] px-2.5 py-1 text-[var(--muted-foreground)]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!resolutionNote.trim() || busyAction !== null}
              className="cursor-pointer rounded bg-[#d9a441] px-2.5 py-1 font-medium text-black disabled:opacity-50"
            >
              {busyAction === 'resolve' ? 'Saving…' : 'Mark Resolved'}
            </button>
          </div>
        </form>
      )}

      {/* Inline Waive Guardrail Form */}
      {isWaiving && (
        <form
          onSubmit={handleWaiveSubmit}
          className="space-y-2 rounded-md border border-[#e5566f]/40 bg-[rgba(229,86,111,0.08)] p-3"
        >
          <div className="text-overline text-[#f47067]">Approve Rule Exception</div>
          <textarea
            rows={2}
            value={waiveReason}
            onChange={(e) => setWaiveReason(e.target.value)}
            placeholder="Audit reason for approving this exception…"
            className="w-full rounded border border-[var(--border)] bg-[var(--background)] p-2 text-xs text-[var(--foreground)]"
          />
          <input
            type="text"
            value={waiveIssueKey}
            onChange={(e) => setWaiveIssueKey(e.target.value)}
            placeholder="Optional Jira Issue Key (e.g. KNOX-12)"
            className="h-7 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono text-xs text-[var(--foreground)]"
          />
          <div className="flex justify-end gap-1.5">
            <button
              type="button"
              onClick={() => setIsWaiving(false)}
              className="cursor-pointer rounded border border-[var(--border)] px-2.5 py-1 text-[var(--muted-foreground)]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!waiveReason.trim() || busyAction !== null}
              className="cursor-pointer rounded bg-[var(--danger)] px-2.5 py-1 font-medium text-white disabled:opacity-50"
            >
              {busyAction === 'waive' ? 'Saving…' : 'Approve Exception'}
            </button>
          </div>
        </form>
      )}

      {/* Status Badges: Resolution / Waiver */}
      {decision.kind === 'doubt' && decision.isResolved && decision.resolutionNote && (
        <section className="space-y-1 rounded-md border border-[#44a282]/40 bg-[rgba(68,162,130,0.1)] p-3">
          <div className="flex items-center gap-1.5 text-overline text-[#56d364]">
            <CheckCircle2 className="size-3.5" aria-hidden />
            Resolved
          </div>
          <p className="text-[var(--foreground)]">{decision.resolutionNote}</p>
        </section>
      )}

      {decision.waivedBy && (
        <section className="space-y-1 rounded-md border border-[#d9a441]/40 bg-[rgba(217,164,65,0.1)] p-3">
          <div className="flex items-center gap-1.5 text-overline text-[#e3b341]">
            <ShieldOff className="size-3.5" aria-hidden />
            Waived by {decision.waivedBy}
            {decision.waivedIssueKey ? ` (${decision.waivedIssueKey})` : ''}
          </div>
          {decision.waiveReason && (
            <p className="text-[var(--foreground)]">{decision.waiveReason}</p>
          )}
        </section>
      )}

      {/* Context Summary */}
      {decision.contextSummary && (
        <section className="space-y-1 rounded-md border border-[var(--border)] bg-[var(--card)] p-3">
          <div className="text-overline">Context</div>
          <p className="leading-relaxed text-[var(--foreground)]">{decision.contextSummary}</p>
        </section>
      )}

      {/* Rationale */}
      {decision.rationale && (
        <section className="space-y-1 rounded-md border border-[var(--border)] bg-[var(--card)] p-3">
          <div className="text-overline">Rationale</div>
          <p className="leading-relaxed text-[var(--foreground)]">{decision.rationale}</p>
        </section>
      )}

      {/* Rejected Alternatives */}
      {decision.rejectedAlternatives.length > 0 && (
        <section className="space-y-1.5">
          <div className="text-overline">Rejected Alternatives</div>
          <ul className="space-y-1">
            {decision.rejectedAlternatives.map((alt) => (
              <li
                key={alt}
                className="rounded border border-[var(--border-subtle)] bg-[var(--card)] px-2.5 py-1.5 text-[var(--muted-foreground)]"
              >
                {alt}
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Symbols */}
      {decision.symbols && decision.symbols.length > 0 && (
        <section className="space-y-1.5">
          <div className="text-overline">Symbols</div>
          <div className="flex flex-wrap gap-1.5">
            {decision.symbols.map((sym) => (
              <span
                key={sym}
                className="inline-flex items-center gap-1 rounded border border-[var(--border)] bg-[var(--card)] px-2 py-0.5 font-mono text-[11px] text-[var(--foreground)]"
              >
                <Code2 className="size-3 text-[var(--primary)]" aria-hidden />
                {sym}
              </span>
            ))}
          </div>
        </section>
      )}

      {/* Affected Files */}
      {decision.files.length > 0 && (
        <section className="space-y-1.5">
          <div className="text-overline">Affected Files</div>
          <ul className="space-y-1">
            {decision.files.map((file) => (
              <li
                key={file}
                className="flex items-center justify-between gap-2 rounded border border-[var(--border-subtle)] bg-[var(--card)] px-2.5 py-1 font-mono text-[11px] text-[var(--foreground)]"
              >
                <span className="flex min-w-0 items-center gap-1.5 truncate">
                  <FileCode2 className="size-3.5 shrink-0 text-[var(--primary)]" aria-hidden />
                  <span className="truncate">{file}</span>
                </span>
                <button
                  type="button"
                  onClick={() => copyText(file, `file:${file}`, 'file path')}
                  aria-label={`Copy ${file}`}
                  className="shrink-0 cursor-pointer text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                >
                  {copiedKey === `file:${file}` ? (
                    <Check className="size-3 text-[var(--success)]" />
                  ) : (
                    <Copy className="size-3" />
                  )}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Causal Lineage Jumps */}
      {causalLinks.length > 0 && (
        <section className="space-y-1.5">
          <div className="flex items-center gap-1.5 text-overline">
            <Link2 className="size-3" aria-hidden />
            Related History ({causalLinks.length})
          </div>
          <ul className="space-y-1">
            {causalLinks.map((link) => (
              <li key={link.id}>
                <button
                  type="button"
                  onClick={() => onSelectDecision(link.target.id)}
                  className="flex w-full cursor-pointer flex-col gap-0.5 rounded border border-[var(--border)] bg-[var(--card)] px-2.5 py-2 text-left transition-colors hover:border-[var(--primary)]/60 hover:bg-[var(--raised)]"
                >
                  <div className="flex items-center justify-between gap-2 font-mono text-[10px] text-[var(--muted-foreground)]">
                    <span>
                      {link.direction === 'outgoing' ? '→' : '←'} {link.relationType}
                    </span>
                    <span className="uppercase">{link.target.kind}</span>
                  </div>
                  <span className="line-clamp-1 text-xs font-medium text-[var(--foreground)]">
                    {link.target.summary}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Tags */}
      {decision.tags.length > 0 && (
        <section className="space-y-1.5">
          <div className="text-overline">Tags</div>
          <div className="flex flex-wrap gap-1.5">
            {decision.tags.map((tag) => (
              <span
                key={tag}
                className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--card)] px-2 py-0.5 font-mono text-[11px] text-[var(--muted-foreground)]"
              >
                <Tag className="size-3" aria-hidden />
                {tag}
              </span>
            ))}
          </div>
        </section>
      )}

      {/* Technical Metadata */}
      <section className="space-y-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--card)] p-3 font-mono text-[11px] text-[var(--muted-foreground)]">
        <div className="flex items-center justify-between">
          <span>ID</span>
          <button
            type="button"
            onClick={() => copyText(decision.id, 'id', 'decision ID')}
            className="flex cursor-pointer items-center gap-1 text-[var(--foreground)] hover:text-[var(--primary)]"
          >
            <span>{decision.id}</span>
            {copiedKey === 'id' ? (
              <Check className="size-3 text-[var(--success)]" />
            ) : (
              <Copy className="size-3" />
            )}
          </button>
        </div>
        {decision.significance && (
          <div className="flex items-center justify-between">
            <span>Significance</span>
            <span className="uppercase text-[var(--foreground)]">{decision.significance}</span>
          </div>
        )}
        {typeof decision.seenCount === 'number' && decision.seenCount > 1 && (
          <div className="flex items-center justify-between">
            <span>Seen Count</span>
            <span className="text-[var(--foreground)]">{decision.seenCount}×</span>
          </div>
        )}
        {decision.commitSha && (
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1">
              <GitCommit className="size-3" aria-hidden /> Commit
            </span>
            {decision.repositorySlug ? (
              <a
                href={`https://github.com/${decision.repositorySlug}/commit/${decision.commitSha}`}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[var(--primary)] underline hover:opacity-80"
              >
                {decision.commitSha.slice(0, 8)}
              </a>
            ) : (
              <span className="text-[var(--foreground)]">{decision.commitSha.slice(0, 8)}</span>
            )}
          </div>
        )}
        {decision.repositorySlug && typeof decision.prNumber === 'number' && (
          <div className="flex items-center justify-between">
            <span>Pull Request</span>
            <a
              href={`https://github.com/${decision.repositorySlug}/pull/${decision.prNumber}`}
              target="_blank"
              rel="noopener noreferrer"
              className="text-[var(--primary)] underline hover:opacity-80"
            >
              {decision.repositorySlug}#{decision.prNumber}
            </a>
          </div>
        )}
        {decision.sessionId && (
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1">
              <GitBranch className="size-3" aria-hidden /> Session
            </span>
            <span className="text-[var(--foreground)]">{decision.sessionId.slice(0, 10)}</span>
          </div>
        )}
      </section>
    </div>
  );
};
