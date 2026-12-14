import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Layers,
  Search,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  Ticket,
  Trash2,
  UserPlus,
  Users,
} from 'lucide-react';
import type {
  CreatedJiraIssue,
  GuardrailCheckResult,
  JiraUserSummary,
  KnoxDecision,
  RosterMember,
  RosterRole,
} from '../../../../src/domain/types';
import type { KnoxUiPort } from '../../services/port';
import type { ToastVariant } from '../layout/shellState';

export const ROSTER_ROLE_OPTIONS: ReadonlyArray<{ value: RosterRole; label: string }> = [
  { value: 'guardrail_owner', label: 'Guardrail owner' },
  { value: 'doubt_resolver', label: 'Doubt resolver' },
  { value: 'reviewer', label: 'Reviewer' },
  { value: 'contributor', label: 'Contributor' },
];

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
  port: KnoxUiPort;
  projectKey: string;
  decisions: KnoxDecision[];
  roster: RosterMember[];
  onRefresh?: () => void;
  onSelectDecision?: (decisionId: string) => void;
  onToast?: (message: string, variant?: ToastVariant) => void;
}

export const RosterView: React.FC<RosterViewProps> = ({
  port,
  projectKey,
  decisions,
  roster,
  onRefresh,
  onSelectDecision,
  onToast,
}) => {
  // Roster state
  const [userQuery, setUserQuery] = useState('');
  const [searchResults, setSearchResults] = useState<JiraUserSummary[]>([]);
  const [selectedUser, setSelectedUser] = useState<JiraUserSummary | null>(null);
  const [role, setRole] = useState<RosterRole>('guardrail_owner');
  const [ownedPaths, setOwnedPaths] = useState('src/*');
  const [rosterBusy, setRosterBusy] = useState(false);

  // Ticket Creator state
  const [issueTypes, setIssueTypes] = useState<string[]>(['Task']);
  const [selectedDecisionId, setSelectedDecisionId] = useState<string>(decisions[0]?.id ?? '');
  const [issueType, setIssueType] = useState('Task');
  const [suggestedAssignee, setSuggestedAssignee] = useState<RosterMember | null>(null);
  const [assigneeAccountId, setAssigneeAccountId] = useState<string>('');
  const [summaryOverride, setSummaryOverride] = useState('');
  const [createdTicket, setCreatedTicket] = useState<CreatedJiraIssue | null>(null);
  const [ticketBusy, setTicketBusy] = useState(false);

  // Guardrails & Packs state
  const [checkFilesInput, setCheckFilesInput] = useState('src/adapters/forgeJiraAdapter.ts');
  const [checkIntent, setCheckIntent] = useState('');
  const [guardrailResult, setGuardrailResult] = useState<GuardrailCheckResult | null>(null);
  const [selectedPack, setSelectedPack] = useState<string>(FRAMEWORK_PACK_OPTIONS[0].value);
  const [waiveDecisionId, setWaiveDecisionId] = useState<string>('');
  const [waiveReason, setWaiveReason] = useState('');
  const [guardrailBusy, setGuardrailBusy] = useState(false);

  const [error, setError] = useState<string | null>(null);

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

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-5 p-6">
      <header className="rounded-lg border border-[var(--border)] bg-[var(--card)] p-5">
        <div className="text-overline">Team Ownership &amp; Governance</div>
        <h1 className="mt-1 flex items-center gap-2 text-lg font-semibold text-[var(--foreground)]">
          <Users className="size-4 text-[var(--primary)]" aria-hidden />
          <span>Knox Roster, Jira Ticket Creator &amp; Guardrails</span>
        </h1>
        <p className="mt-1 text-xs text-[var(--muted-foreground)]">
          Map Jira users to owned file paths, route &amp; create Jira follow-up tickets, and enforce or waive guardrails in{' '}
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
        {/* Panel 1: Knox Roster */}
        <section className="rounded-lg border border-[var(--border)] bg-[var(--card)] p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[var(--foreground)]">
              <Users className="size-4 text-[var(--primary)]" aria-hidden />
              <span>Knox Roster ({roster.length})</span>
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
              disabled={rosterBusy}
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
                    disabled={rosterBusy}
                    className="sm:col-span-2 inline-flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-md bg-[var(--primary)] px-3 text-xs font-medium text-white hover:opacity-90 disabled:opacity-50"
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
                      <span className="rounded border border-[#4a8ad6]/40 bg-[var(--primary-muted)] px-1.5 py-0.5 font-mono text-[10px] text-[#79b8ff]">
                        {member.role}
                      </span>
                    </div>
                    <div className="mt-0.5 truncate font-mono text-[11px] text-[var(--muted-foreground)]">
                      {member.ownedPaths.length > 0 ? member.ownedPaths.join(', ') : 'All paths'}
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-label={`Remove ${member.displayName}`}
                    onClick={() => void handleRemoveMember(member)}
                    disabled={rosterBusy}
                    className="cursor-pointer rounded p-1.5 text-[var(--muted-foreground)] hover:bg-[var(--card)] hover:text-[#f47067]"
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
                  {roster.map((m) => (
                    <option key={m.accountId} value={m.accountId}>
                      {m.displayName} ({m.role})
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
              disabled={ticketBusy || !selectedDecisionId}
              className="inline-flex h-9 w-full cursor-pointer items-center justify-center gap-1.5 rounded-md bg-[var(--primary)] px-4 text-xs font-medium text-white hover:opacity-90 disabled:opacity-50"
            >
              <Ticket className="size-3.5" aria-hidden />
              <span>{ticketBusy ? 'Creating Jira Ticket…' : 'Create & Assign Ticket'}</span>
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
                disabled={guardrailBusy}
                className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--background)] px-3.5 text-xs font-medium text-[var(--foreground)] hover:border-[var(--primary)] disabled:opacity-50"
              >
                <Layers className="size-3.5" aria-hidden />
                <span>Apply Pack</span>
              </button>
            </div>
          </div>

          <form onSubmit={(e) => void handleWaiveGuardrail(e)} className="space-y-3 border-t border-[var(--border)] pt-4">
            <h3 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[var(--foreground)]">
              <ShieldOff className="size-4 text-[#e3b341]" aria-hidden />
              <span>Waive Active Guardrail</span>
            </h3>
            <select
              aria-label="Guardrail to waive"
              value={waiveDecisionId}
              onChange={(e) => setWaiveDecisionId(e.target.value)}
              className="h-9 w-full rounded-md border border-[var(--border)] bg-[var(--background)] px-2.5 text-xs text-[var(--foreground)]"
            >
              {activeGuardrails.length === 0 ? (
                <option value="">No active guardrails</option>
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
              aria-label="Waive justification"
              value={waiveReason}
              onChange={(e) => setWaiveReason(e.target.value)}
              placeholder="Justification for waiving this guardrail…"
              className="h-9 w-full rounded-md border border-[var(--border)] bg-[var(--background)] px-3 text-xs text-[var(--foreground)]"
            />
            <button
              type="submit"
              disabled={guardrailBusy || !waiveDecisionId}
              className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-md border border-[#d9a441]/40 bg-[rgba(217,164,65,0.14)] px-3.5 text-xs font-medium text-[#e3b341] hover:opacity-90 disabled:opacity-50"
            >
              <ShieldOff className="size-3.5" aria-hidden />
              <span>Waive Guardrail</span>
            </button>
          </form>
        </div>
      </section>
    </div>
  );
};
