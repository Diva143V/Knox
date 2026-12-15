import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  Ticket,
  UserCheck,
} from 'lucide-react';
import type { KnoxCapabilities } from '../../../../src/domain/authPolicy';
import type {
  CreatedJiraIssue,
  JiraUserSummary,
  KnoxDecision,
  RosterMember,
} from '../../../../src/domain/types';
import type { KnoxUiPort } from '../../services/port';
import type { ToastVariant } from '../layout/shellState';
import { useOptionalKnoxWorkspace } from '../../context/KnoxWorkspace';
import { DEFAULT_PERMISSIVE_CAPABILITIES } from '../../lib/capabilities';

export interface AssigneeOption {
  accountId: string;
  displayName: string;
  roleLabel: string;
  isRosterOwner: boolean;
  openIssues?: number;
}

export function buildAssigneeOptions(
  roster: RosterMember[],
  assignableUsers: JiraUserSummary[],
  workloadByAccountId: Record<string, number> = {},
): AssigneeOption[] {
  const seen = new Set<string>();
  const options: AssigneeOption[] = [];

  for (const m of roster) {
    if (!m.accountId || seen.has(m.accountId)) continue;
    seen.add(m.accountId);
    options.push({
      accountId: m.accountId,
      displayName: m.displayName,
      roleLabel: m.role,
      isRosterOwner: true,
      openIssues: workloadByAccountId[m.accountId],
    });
  }

  for (const u of assignableUsers) {
    if (!u.accountId || seen.has(u.accountId)) continue;
    seen.add(u.accountId);
    options.push({
      accountId: u.accountId,
      displayName: u.displayName,
      roleLabel: 'Jira user',
      isRosterOwner: false,
      openIssues: workloadByAccountId[u.accountId],
    });
  }

  return options;
}

export async function createTicketAction(
  port: KnoxUiPort,
  input: {
    projectKey: string;
    decisionId: string;
    issueType?: string;
    assigneeAccountId?: string | null;
    summaryOverride?: string;
  },
): Promise<CreatedJiraIssue> {
  return port.createTicketFromDecision({
    projectKey: input.projectKey,
    decisionId: input.decisionId,
    issueType: input.issueType || 'Task',
    assigneeAccountId: input.assigneeAccountId || null,
    summaryOverride: input.summaryOverride?.trim() || undefined,
  });
}

export async function reassignIssueAction(
  port: KnoxUiPort,
  projectKey: string,
  issueKey: string,
  assigneeAccountId: string,
): Promise<{ ok: true }> {
  const trimmedKey = issueKey.trim();
  if (!trimmedKey) {
    throw new Error('Enter a Jira issue key to reassign.');
  }
  if (!assigneeAccountId) {
    throw new Error('Select an assignee.');
  }
  return port.reassignIssue(projectKey, trimmedKey, assigneeAccountId);
}

export interface TicketActionsPanelProps {
  port?: KnoxUiPort;
  projectKey?: string;
  decisions?: KnoxDecision[];
  roster?: RosterMember[];
  capabilities?: KnoxCapabilities;
  onRefresh?: () => void;
  onToast?: (message: string, variant?: ToastVariant) => void;
  onError?: (message: string | null) => void;
}

export const TicketActionsPanel: React.FC<TicketActionsPanelProps> = ({
  port: portProp,
  projectKey: projectKeyProp,
  decisions: decisionsProp,
  roster: rosterProp,
  capabilities: capabilitiesProp,
  onRefresh: onRefreshProp,
  onToast: onToastProp,
  onError,
}) => {
  const workspace = useOptionalKnoxWorkspace();
  const port = portProp ?? workspace?.port;
  if (!port) {
    throw new Error('TicketActionsPanel requires a KnoxWorkspaceProvider or port prop');
  }
  const projectKey = projectKeyProp ?? workspace?.projectKey ?? '';
  const decisions = decisionsProp ?? workspace?.decisions ?? [];
  const roster = rosterProp ?? workspace?.roster ?? [];
  const caps = capabilitiesProp ?? workspace?.effectiveCapabilities ?? DEFAULT_PERMISSIVE_CAPABILITIES;
  const onRefresh = onRefreshProp ?? (workspace ? () => void workspace.refresh() : undefined);
  const onToast = onToastProp ?? workspace?.showToast;

  const [assignableUsers, setAssignableUsers] = useState<JiraUserSummary[]>([]);
  const [issueTypes, setIssueTypes] = useState<string[]>(['Task']);
  const [selectedDecisionId, setSelectedDecisionId] = useState<string>(decisions[0]?.id ?? '');
  const [issueType, setIssueType] = useState('Task');
  const [suggestedAssignee, setSuggestedAssignee] = useState<RosterMember | null>(null);
  const [assigneeAccountId, setAssigneeAccountId] = useState<string>('');
  const [summaryOverride, setSummaryOverride] = useState('');
  const [createdTicket, setCreatedTicket] = useState<CreatedJiraIssue | null>(null);
  const [ticketBusy, setTicketBusy] = useState(false);

  const linkedIssueKeys = useMemo(
    () =>
      Array.from(
        new Set(decisions.map((d) => d.issueKey).filter((k): k is string => Boolean(k))),
      ),
    [decisions],
  );
  const [reassignIssueKey, setReassignIssueKey] = useState<string>(linkedIssueKeys[0] ?? '');
  const [reassignAccountId, setReassignAccountId] = useState<string>(roster[0]?.accountId ?? '');
  const [reassignBusy, setReassignBusy] = useState(false);

  const assigneeOptions = useMemo(
    () => buildAssigneeOptions(roster, assignableUsers),
    [roster, assignableUsers],
  );

  useEffect(() => {
    if (!selectedDecisionId && decisions.length > 0) {
      setSelectedDecisionId(decisions[0]!.id);
    }
  }, [decisions, selectedDecisionId]);

  useEffect(() => {
    if (!projectKey) return;
    let cancelled = false;
    void port
      .getProjectIssueTypes(projectKey)
      .then((res) => {
        if (!cancelled && res.issueTypes.length > 0) {
          setIssueTypes(res.issueTypes);
          setIssueType(res.issueTypes[0]!);
        }
      })
      .catch(() => undefined);
    void port
      .searchAssignableUsers(projectKey, '')
      .then((users) => {
        if (!cancelled) {
          setAssignableUsers(users);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [port, projectKey]);

  useEffect(() => {
    if (!projectKey || !selectedDecisionId) return;
    let cancelled = false;
    void port
      .suggestAssignee(projectKey, selectedDecisionId)
      .then((match) => {
        if (!cancelled) {
          setSuggestedAssignee(match?.accountId ? match : null);
          setAssigneeAccountId(match?.accountId ?? '');
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [port, projectKey, selectedDecisionId]);

  const handleCreateTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedDecisionId) return;
    setTicketBusy(true);
    onError?.(null);
    setCreatedTicket(null);
    try {
      const created = await createTicketAction(port, {
        projectKey,
        decisionId: selectedDecisionId,
        issueType,
        assigneeAccountId: assigneeAccountId || null,
        summaryOverride,
      });
      setCreatedTicket(created);
      setSummaryOverride('');
      onToast?.(`Created Jira ticket ${created.key}`, 'success');
      onRefresh?.();
    } catch (err) {
      onError?.(err instanceof Error ? err.message : 'Failed to create Jira ticket');
    } finally {
      setTicketBusy(false);
    }
  };

  const handleReassignIssue = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!caps.canCreateTicket) return;
    setReassignBusy(true);
    onError?.(null);
    try {
      await reassignIssueAction(port, projectKey, reassignIssueKey, reassignAccountId);
      onToast?.(`Reassigned ${reassignIssueKey.trim()}`, 'success');
      onRefresh?.();
    } catch (err) {
      onError?.(err instanceof Error ? err.message : 'Failed to reassign Jira issue');
    } finally {
      setReassignBusy(false);
    }
  };

  return (
    <section className="rounded-lg border border-[var(--border)] bg-[var(--card)] p-5 space-y-4">
      <h2 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[var(--foreground)]">
        <Ticket className="size-4 text-[var(--primary)]" aria-hidden />
        <span>Create &amp; Assign Jira Ticket</span>
      </h2>

      <form onSubmit={(e) => void handleCreateTicket(e)} className="space-y-3">
        <div>
          <label
            htmlFor="knox-ticket-decision"
            className="mb-1 block text-[11px] font-medium text-[var(--muted-foreground)]"
          >
            Source Decision or Doubt
          </label>
          <select
            id="knox-ticket-decision"
            value={selectedDecisionId}
            onChange={(e) => setSelectedDecisionId(e.target.value)}
            className="h-9 w-full rounded-md border border-[var(--border)] bg-[var(--background)] px-2.5 text-xs text-[var(--foreground)]"
          >
            {decisions.length === 0 ? (
              <option value="">No decisions available</option>
            ) : (
              decisions.map((d) => (
                <option key={d.id} value={d.id}>
                  [{d.kind}] {d.summary}
                </option>
              ))
            )}
          </select>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label
              htmlFor="knox-ticket-type"
              className="mb-1 block text-[11px] font-medium text-[var(--muted-foreground)]"
            >
              Issue Type
            </label>
            <select
              id="knox-ticket-type"
              value={issueType}
              onChange={(e) => setIssueType(e.target.value)}
              className="h-9 w-full rounded-md border border-[var(--border)] bg-[var(--background)] px-2.5 text-xs text-[var(--foreground)]"
            >
              {issueTypes.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="knox-ticket-assignee"
              className="mb-1 block text-[11px] font-medium text-[var(--muted-foreground)]"
            >
              Assignee {suggestedAssignee ? `(Suggested: ${suggestedAssignee.displayName})` : ''}
            </label>
            <select
              id="knox-ticket-assignee"
              value={assigneeAccountId}
              onChange={(e) => setAssigneeAccountId(e.target.value)}
              className="h-9 w-full rounded-md border border-[var(--border)] bg-[var(--background)] px-2.5 text-xs text-[var(--foreground)]"
            >
              <option value="">Unassigned</option>
              {assigneeOptions.map((opt) => (
                <option key={opt.accountId} value={opt.accountId}>
                  {opt.isRosterOwner ? '★ ' : ''}
                  {opt.displayName} ({opt.roleLabel}
                  {typeof opt.openIssues === 'number' ? ` · ${opt.openIssues} open` : ''})
                </option>
              ))}
            </select>
          </div>
        </div>

        <div>
          <label
            htmlFor="knox-ticket-summary"
            className="mb-1 block text-[11px] font-medium text-[var(--muted-foreground)]"
          >
            Summary Override (optional)
          </label>
          <input
            id="knox-ticket-summary"
            type="text"
            value={summaryOverride}
            onChange={(e) => setSummaryOverride(e.target.value)}
            placeholder="Leave blank to use decision summary"
            className="h-9 w-full rounded-md border border-[var(--border)] bg-[var(--background)] px-3 text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)]"
          />
        </div>

        <button
          type="submit"
          disabled={ticketBusy || !selectedDecisionId || !caps.canCreateTicket}
          className="inline-flex h-9 w-full cursor-pointer items-center justify-center gap-1.5 rounded-md bg-[var(--primary)] px-4 text-xs font-medium text-white hover:opacity-90 disabled:opacity-50"
        >
          <Ticket className="size-3.5" aria-hidden />
          <span>{ticketBusy ? 'Creating Jira Ticket…' : 'Create & Assign Ticket'}</span>
        </button>
      </form>

      <form
        onSubmit={(e) => void handleReassignIssue(e)}
        className="space-y-3 border-t border-[var(--border)] pt-4"
      >
        <h3 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[var(--foreground)]">
          <UserCheck className="size-3.5 text-[var(--primary)]" aria-hidden />
          <span>Reassign Linked Issue</span>
        </h3>
        <div className="grid gap-2 sm:grid-cols-2">
          <input
            type="text"
            aria-label="Issue key to reassign"
            value={reassignIssueKey}
            onChange={(e) => setReassignIssueKey(e.target.value)}
            placeholder="Issue key (e.g. KNOX-12)"
            list="knox-linked-issues"
            className="h-9 rounded-md border border-[var(--border)] bg-[var(--background)] px-2.5 font-mono text-xs text-[var(--foreground)]"
          />
          <datalist id="knox-linked-issues">
            {linkedIssueKeys.map((k) => (
              <option key={k} value={k} />
            ))}
          </datalist>
          <select
            aria-label="Reassign to"
            value={reassignAccountId}
            onChange={(e) => setReassignAccountId(e.target.value)}
            className="h-9 rounded-md border border-[var(--border)] bg-[var(--background)] px-2.5 text-xs text-[var(--foreground)]"
          >
            <option value="">Select assignee…</option>
            {assigneeOptions.map((opt) => (
              <option key={opt.accountId} value={opt.accountId}>
                {opt.isRosterOwner ? '★ ' : ''}
                {opt.displayName} ({opt.roleLabel})
              </option>
            ))}
          </select>
        </div>
        <button
          type="submit"
          disabled={reassignBusy || !caps.canCreateTicket}
          className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--background)] px-3 text-xs font-medium text-[var(--foreground)] hover:border-[var(--primary)] disabled:opacity-50"
        >
          <UserCheck className="size-3.5" aria-hidden />
          <span>{reassignBusy ? 'Reassigning…' : 'Reassign Issue'}</span>
        </button>
      </form>

      {createdTicket && (
        <div className="flex items-center justify-between gap-2 rounded-md border border-[#44a282]/40 bg-[rgba(68,162,130,0.12)] p-3 text-xs text-[#56d364]">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="size-4 shrink-0" aria-hidden />
            <span>Created {createdTicket.key}</span>
          </div>
          <a
            href={createdTicket.url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 font-mono underline"
          >
            <span>Open</span>
            <ExternalLink className="size-3" aria-hidden />
          </a>
        </div>
      )}
    </section>
  );
};
