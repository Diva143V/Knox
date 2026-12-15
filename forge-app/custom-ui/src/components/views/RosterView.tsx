import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  GitPullRequest,
  Layers,
  Lock,
  Search,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  Ticket,
  Trash2,
  UserCheck,
  UserPlus,
  Users,
} from 'lucide-react';
import type {
  CapabilitySet,
  CreatedJiraIssue,
  GuardrailCheckResult,
  JiraUserSummary,
  KnoxDecision,
  RosterMember,
  RosterRole,
} from '../../../../src/domain/types';
import type { CheckDiffResult, KnoxUiPort } from '../../services/port';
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

export interface CheckDiffFormInput {
  projectKey: string;
  diff: string;
  repositorySlug?: string;
  prNumber?: string;
  commitSha?: string;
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

export const ROSTER_ROLE_OPTIONS: ReadonlyArray<{
  value: RosterRole;
  label: string;
  rights: string;
}> = [
  {
    value: 'guardrail_owner',
    label: 'Policy owner',
    rights: 'Read, record/update decisions, and approve rule exceptions',
  },
  {
    value: 'doubt_resolver',
    label: 'Question resolver',
    rights: 'Read, record/update decisions, and mark open questions resolved',
  },
  {
    value: 'reviewer',
    label: 'Reviewer',
    rights: 'Read-only access (blocks changes and ticket edits)',
  },
  {
    value: 'contributor',
    label: 'Contributor',
    rights: 'Read and record/update decisions & create tickets',
  },
];

export function describeRosterRole(role: RosterRole): string {
  return ROSTER_ROLE_OPTIONS.find((r) => r.value === role)?.rights ?? role;
}

export const FRAMEWORK_PACK_OPTIONS = [
  { value: 'atlassian-forge', label: 'Atlassian Forge' },
  { value: 'react-ts', label: 'React + TypeScript' },
  { value: 'rust-tauri', label: 'Rust + Tauri' },
  { value: 'security-auth', label: 'Security & Auth' },
] as const;

export function parseCommaList(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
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

export interface RosterViewProps {
  port?: KnoxUiPort;
  projectKey?: string;
  decisions?: KnoxDecision[];
  roster?: RosterMember[];
  capabilities?: CapabilitySet;
  onRefresh?: () => void;
  onSelectDecision?: (decisionId: string) => void;
  onToast?: (message: string, variant?: ToastVariant) => void;
}

export const RosterView: React.FC<RosterViewProps> = ({
  port: portProp,
  projectKey: projectKeyProp,
  decisions: decisionsProp,
  roster: rosterProp,
  capabilities: capabilitiesProp,
  onRefresh: onRefreshProp,
  onSelectDecision,
  onToast: onToastProp,
}) => {
  const workspace = useOptionalKnoxWorkspace();
  const port = portProp ?? workspace?.port;
  if (!port) {
    throw new Error('RosterView requires a KnoxWorkspaceProvider or port prop');
  }
  const projectKey = projectKeyProp ?? workspace?.projectKey ?? '';
  const decisions = decisionsProp ?? workspace?.decisions ?? [];
  const roster = rosterProp ?? workspace?.roster ?? [];
  const caps = capabilitiesProp ?? workspace?.effectiveCapabilities ?? DEFAULT_PERMISSIVE_CAPABILITIES;
  const onRefresh = onRefreshProp ?? (workspace ? () => void workspace.refresh() : undefined);
  const onToast = onToastProp ?? workspace?.showToast;

  // Roster state
  const [userQuery, setUserQuery] = useState('');
  const [searchResults, setSearchResults] = useState<JiraUserSummary[]>([]);
  const [assignableUsers, setAssignableUsers] = useState<JiraUserSummary[]>([]);
  const [selectedUser, setSelectedUser] = useState<JiraUserSummary | null>(null);
  const [role, setRole] = useState<RosterRole>('guardrail_owner');
  const [ownedPaths, setOwnedPaths] = useState('src/*');
  const [rosterBusy, setRosterBusy] = useState(false);

  // Ticket Creator & Reassign state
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

  // Guardrails & Packs state
  const [checkFilesInput, setCheckFilesInput] = useState('src/adapters/forgeJiraAdapter.ts');
  const [checkIntent, setCheckIntent] = useState('');
  const [guardrailResult, setGuardrailResult] = useState<GuardrailCheckResult | null>(null);
  const [selectedPack, setSelectedPack] = useState<string>(FRAMEWORK_PACK_OPTIONS[0].value);
  const [waiveDecisionId, setWaiveDecisionId] = useState<string>('');
  const [waiveReason, setWaiveReason] = useState('');
  const [guardrailBusy, setGuardrailBusy] = useState(false);

  // PR / Diff Evaluator state
  const [repositorySlug, setRepositorySlug] = useState('');
  const [prNumberInput, setPrNumberInput] = useState('');
  const [commitShaInput, setCommitShaInput] = useState('');
  const [diffInput, setDiffInput] = useState('');
  const [diffResult, setDiffResult] = useState<CheckDiffResult | null>(null);
  const [diffBusy, setDiffBusy] = useState(false);

  const [error, setError] = useState<string | null>(null);

  const assigneeOptions = useMemo(
    () => buildAssigneeOptions(roster, assignableUsers),
    [roster, assignableUsers],
  );

  const activeGuardrails = useMemo(
    () => decisions.filter((d) => d.kind === 'guardrail' && d.isCurrent),
    [decisions],
  );

  useEffect(() => {
    if (!selectedDecisionId && decisions.length > 0) {
      setSelectedDecisionId(decisions[0]!.id);
    }
  }, [decisions, selectedDecisionId]);

  useEffect(() => {
    if (!waiveDecisionId && activeGuardrails.length > 0) {
      setWaiveDecisionId(activeGuardrails[0]!.id);
    }
  }, [activeGuardrails, waiveDecisionId]);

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

  const handleSearchUsers = async (e: React.FormEvent) => {
    e.preventDefault();
    setRosterBusy(true);
    setError(null);
    try {
      const users = await port.searchAssignableUsers(projectKey, userQuery.trim());
      setSearchResults(users);
      if (users.length === 1) {
        setSelectedUser(users[0]!);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to search Jira users');
    } finally {
      setRosterBusy(false);
    }
  };

  const handleAddMember = async () => {
    if (!selectedUser) return;
    setRosterBusy(true);
    setError(null);
    try {
      await port.addRosterMember({
        projectKey,
        accountId: selectedUser.accountId,
        displayName: selectedUser.displayName,
        role,
        ownedPaths: parseCommaList(ownedPaths),
      });
      onToast?.(`Added ${selectedUser.displayName} to Knox roster`, 'success');
      setSelectedUser(null);
      setSearchResults([]);
      setUserQuery('');
      onRefresh?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add roster member');
    } finally {
      setRosterBusy(false);
    }
  };

  const handleRemoveMember = async (member: RosterMember) => {
    setRosterBusy(true);
    setError(null);
    try {
      await port.removeRosterMember(projectKey, member.accountId);
      onToast?.(`Removed ${member.displayName} from roster`, 'info');
      onRefresh?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove roster member');
    } finally {
      setRosterBusy(false);
    }
  };

  const handleUpdateMemberRole = async (member: RosterMember, nextRole: RosterRole) => {
    if (nextRole === member.role) return;
    setRosterBusy(true);
    setError(null);
    try {
      await port.addRosterMember({
        projectKey,
        accountId: member.accountId,
        displayName: member.displayName,
        role: nextRole,
        ownedPaths: member.ownedPaths,
      });
      onToast?.(`Updated ${member.displayName} role to ${nextRole}`, 'success');
      onRefresh?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update member role');
    } finally {
      setRosterBusy(false);
    }
  };

  const handleCreateTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedDecisionId) return;
    setTicketBusy(true);
    setError(null);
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
      setError(err instanceof Error ? err.message : 'Failed to create Jira ticket');
    } finally {
      setTicketBusy(false);
    }
  };

  const handleCheckGuardrails = async (e: React.FormEvent) => {
    e.preventDefault();
    setGuardrailBusy(true);
    setError(null);
    try {
      const res = await checkGuardrailsAction(port, projectKey, checkFilesInput, checkIntent);
      setGuardrailResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Guardrail check failed');
    } finally {
      setGuardrailBusy(false);
    }
  };

  const handleApplyPack = async () => {
    setGuardrailBusy(true);
    setError(null);
    try {
      const added = await applyFrameworkPackAction(port, projectKey, selectedPack);
      onToast?.(`Applied ${selectedPack} pack (${added.length} guardrails)`, 'success');
      onRefresh?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to apply framework pack');
    } finally {
      setGuardrailBusy(false);
    }
  };

  const handleWaiveGuardrail = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!caps.canWaiveGuardrail) return;
    if (!waiveDecisionId || !waiveReason.trim()) {
      setError('Select a guardrail and enter a waive reason.');
      return;
    }
    setGuardrailBusy(true);
    setError(null);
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
      setError(err instanceof Error ? err.message : 'Failed to waive guardrail');
    } finally {
      setGuardrailBusy(false);
    }
  };

  const handleReassignIssue = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!caps.canCreateTicket) return;
    setReassignBusy(true);
    setError(null);
    try {
      await reassignIssueAction(port, projectKey, reassignIssueKey, reassignAccountId);
      onToast?.(`Reassigned ${reassignIssueKey.trim()}`, 'success');
      onRefresh?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to reassign Jira issue');
    } finally {
      setReassignBusy(false);
    }
  };

  const handleCheckDiff = async (e: React.FormEvent) => {
    e.preventDefault();
    setDiffBusy(true);
    setError(null);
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
      setError(err instanceof Error ? err.message : 'PR / Diff guardrail evaluation failed');
    } finally {
      setDiffBusy(false);
    }
  };

  const isReadOnly = !caps.canManageRoster && !caps.canCreateTicket && !caps.canWaiveGuardrail;

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-5 p-6">
      <header className="rounded-lg border border-[var(--border)] bg-[var(--card)] p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-overline">Team Ownership &amp; Governance</div>
          {isReadOnly && (
            <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--background)] px-2.5 py-0.5 font-mono text-[11px] text-[var(--muted-foreground)]">
              <Lock className="size-3" aria-hidden />
              Read-only ({caps.role})
            </span>
          )}
        </div>
        <h1 className="mt-1 flex items-center gap-2 text-lg font-semibold text-[var(--foreground)]">
          <Users className="size-4 text-[var(--primary)]" aria-hidden />
          <span>Team Permissions, Jira Tickets &amp; Rules</span>
        </h1>
        <p className="mt-1 text-xs text-[var(--muted-foreground)]">
          Assign Jira teammates to codebase areas, route &amp; create follow-up tickets, and check or approve rule exceptions in{' '}
          <span className="font-mono text-[var(--foreground)]">{projectKey}</span>.
        </p>
      </header>

      {error && (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-lg border border-[#e5566f]/40 bg-[rgba(229,86,111,0.12)] px-4 py-3 text-xs text-[#f47067]"
        >
          <AlertTriangle className="size-4 shrink-0" aria-hidden />
          <span>{error}</span>
        </div>
      )}

      <div className="grid gap-5 lg:grid-cols-2">
        {/* Panel 1: Team & Permissions */}
        <section className="rounded-lg border border-[var(--border)] bg-[var(--card)] p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[var(--foreground)]">
              <Users className="size-4 text-[var(--primary)]" aria-hidden />
              <span>Team &amp; Permissions ({roster.length})</span>
            </h2>
          </div>

          <form onSubmit={(e) => void handleSearchUsers(e)} className="flex gap-2">
            <input
              type="text"
              aria-label="Search Jira assignable users"
              value={userQuery}
              onChange={(e) => setUserQuery(e.target.value)}
              placeholder="Search Jira users by name or email…"
              className="h-8 flex-1 rounded-md border border-[var(--border)] bg-[var(--background)] px-3 text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:border-[var(--primary)] focus:outline-none"
            />
            <button
              type="submit"
              disabled={rosterBusy || !caps.canManageRoster}
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--background)] px-3 text-xs font-medium text-[var(--foreground)] hover:border-[var(--primary)] disabled:opacity-50"
            >
              <Search className="size-3.5" aria-hidden />
              <span>Search</span>
            </button>
          </form>

          {searchResults.length > 0 && (
            <div className="space-y-2 rounded-md border border-[var(--border)] bg-[var(--background)] p-3">
              <div className="text-[11px] font-medium text-[var(--muted-foreground)]">
                Select user to add:
              </div>
              <div className="flex flex-wrap gap-1.5">
                {searchResults.map((u) => (
                  <button
                    key={u.accountId}
                    type="button"
                    onClick={() => setSelectedUser(u)}
                    className={`cursor-pointer rounded-md border px-2.5 py-1 text-xs ${
                      selectedUser?.accountId === u.accountId
                        ? 'border-[var(--primary)] bg-[var(--primary-muted)] text-[#79b8ff]'
                        : 'border-[var(--border)] bg-[var(--card)] text-[var(--foreground)]'
                    }`}
                  >
                    {u.displayName}
                  </button>
                ))}
              </div>
              {selectedUser && (
                <div className="grid gap-2 pt-2 sm:grid-cols-2">
                  <select
                    aria-label="Roster role"
                    value={role}
                    onChange={(e) => setRole(e.target.value as RosterRole)}
                    className="h-8 rounded-md border border-[var(--border)] bg-[var(--card)] px-2 text-xs text-[var(--foreground)]"
                  >
                    {ROSTER_ROLE_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    aria-label="Owned path globs"
                    value={ownedPaths}
                    onChange={(e) => setOwnedPaths(e.target.value)}
                    placeholder="src/adapters/, src/resolvers/*"
                    className="h-8 rounded-md border border-[var(--border)] bg-[var(--card)] px-2.5 font-mono text-xs text-[var(--foreground)]"
                  />
                  <button
                    type="button"
                    onClick={() => void handleAddMember()}
                    disabled={rosterBusy || !caps.canManageRoster}
                    className="sm:col-span-2 inline-flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-md bg-[var(--primary)] px-3 text-xs font-medium text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <UserPlus className="size-3.5" aria-hidden />
                    <span>Add {selectedUser.displayName} to Roster</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {roster.length === 0 ? (
            <div className="rounded-md border border-[var(--border)] bg-[var(--background)] p-4 text-xs text-[var(--muted-foreground)]">
              No roster members registered yet. Search Jira users above to assign path owners.
            </div>
          ) : (
            <ul className="space-y-2">
              {roster.map((member) => (
                <li
                  key={member.accountId}
                  className="flex items-center justify-between gap-3 rounded-md border border-[var(--border)] bg-[var(--background)] p-3"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-xs font-medium text-[var(--foreground)]">
                        {member.displayName}
                      </span>
                      {caps.canManageRoster ? (
                        <select
                          aria-label={`Role for ${member.displayName}`}
                          value={member.role}
                          disabled={rosterBusy}
                          onChange={(e) =>
                            void handleUpdateMemberRole(member, e.target.value as RosterRole)
                          }
                          title={describeRosterRole(member.role)}
                          className="rounded border border-[#4a8ad6]/40 bg-[var(--primary-muted)] px-1.5 py-0.5 font-mono text-[10px] text-[#79b8ff] focus:border-[var(--primary)] focus:outline-none disabled:opacity-50"
                        >
                          {ROSTER_ROLE_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span
                          title={describeRosterRole(member.role)}
                          className="rounded border border-[#4a8ad6]/40 bg-[var(--primary-muted)] px-1.5 py-0.5 font-mono text-[10px] text-[#79b8ff]"
                        >
                          {member.role}
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 truncate font-mono text-[11px] text-[var(--muted-foreground)]">
                      {member.ownedPaths.length > 0 ? member.ownedPaths.join(', ') : 'All paths'}
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-label={`Remove ${member.displayName}`}
                    onClick={() => void handleRemoveMember(member)}
                    disabled={rosterBusy || !caps.canManageRoster}
                    className="cursor-pointer rounded p-1.5 text-[var(--muted-foreground)] hover:bg-[var(--card)] hover:text-[#f47067] disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Trash2 className="size-3.5" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* Panel 2: Create & Assign Jira Ticket */}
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
      </div>

      {/* Panel 3: Guardrail Check, Framework Packs & Waive */}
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
              disabled={guardrailBusy || !waiveDecisionId || !caps.canWaiveGuardrail}
              className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-md border border-[#d9a441]/40 bg-[rgba(217,164,65,0.14)] px-3.5 text-xs font-medium text-[#e3b341] hover:opacity-90 disabled:opacity-50"
            >
              <ShieldOff className="size-3.5" aria-hidden />
              <span>Approve Exception</span>
            </button>
          </form>
        </div>
      </section>

      {/* Panel 4: PR / Diff Guardrail Evaluator */}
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
    </div>
  );
};
