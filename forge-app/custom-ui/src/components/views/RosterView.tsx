import React, { useState } from 'react';
import {
  AlertTriangle,
  Lock,
  Search,
  Trash2,
  UserPlus,
  Users,
} from 'lucide-react';
import type { KnoxCapabilities } from '../../../../src/domain/authPolicy';
import type {
  JiraUserSummary,
  KnoxDecision,
  RosterMember,
  RosterRole,
} from '../../../../src/domain/types';
import type { KnoxUiPort } from '../../services/port';
import type { ToastVariant } from '../layout/shellState';
import { useOptionalKnoxWorkspace } from '../../context/KnoxWorkspace';
import { DEFAULT_PERMISSIVE_CAPABILITIES } from '../../lib/capabilities';
import { parseCommaList } from '../../lib/parseCommaList';
import {
  ArchitectureRulesPanel,
  FRAMEWORK_PACK_OPTIONS,
  applyFrameworkPackAction,
  checkDiffAction,
  checkGuardrailsAction,
  type CheckDiffFormInput,
} from './ArchitectureRulesPanel';
import {
  TicketActionsPanel,
  buildAssigneeOptions,
  createTicketAction,
  reassignIssueAction,
  type AssigneeOption,
} from './TicketActionsPanel';

export {
  FRAMEWORK_PACK_OPTIONS,
  applyFrameworkPackAction,
  buildAssigneeOptions,
  checkDiffAction,
  checkGuardrailsAction,
  createTicketAction,
  parseCommaList,
  reassignIssueAction,
};
export type { AssigneeOption, CheckDiffFormInput };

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

export interface RosterViewProps {
  port?: KnoxUiPort;
  projectKey?: string;
  decisions?: KnoxDecision[];
  roster?: RosterMember[];
  capabilities?: KnoxCapabilities;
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

  const [userQuery, setUserQuery] = useState('');
  const [searchResults, setSearchResults] = useState<JiraUserSummary[]>([]);
  const [selectedUser, setSelectedUser] = useState<JiraUserSummary | null>(null);
  const [role, setRole] = useState<RosterRole>('guardrail_owner');
  const [ownedPaths, setOwnedPaths] = useState('src/*');
  const [rosterBusy, setRosterBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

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

  const isReadOnly = !caps.canManageRoster && !caps.canCreateTicket && !caps.canWaiveGuardrails;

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

        <TicketActionsPanel
          port={portProp}
          projectKey={projectKeyProp}
          decisions={decisionsProp}
          roster={rosterProp}
          capabilities={capabilitiesProp}
          onRefresh={onRefreshProp}
          onToast={onToastProp}
          onError={setError}
        />
      </div>

      <ArchitectureRulesPanel
        port={portProp}
        projectKey={projectKeyProp}
        decisions={decisionsProp}
        capabilities={capabilitiesProp}
        onRefresh={onRefreshProp}
        onSelectDecision={onSelectDecision}
        onToast={onToastProp}
        onError={setError}
      />
    </div>
  );
};
