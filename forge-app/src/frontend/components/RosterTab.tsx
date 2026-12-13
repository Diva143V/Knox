import {
  Button,
  DynamicTable,
  Heading,
  Label,
  RadioGroup,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  Textfield,
} from '@forge/react';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { JiraUserSummary, RosterMember, RosterRole } from '../../domain/types.js';
import { formatInvokeError } from './invokeError.js';
import { knoxInvoke } from './knoxInvoke.js';

const ROLE_OPTIONS: Array<{ label: string; value: RosterRole }> = [
  { label: 'Guardrail owner', value: 'guardrail_owner' },
  { label: 'Doubt resolver', value: 'doubt_resolver' },
  { label: 'Reviewer', value: 'reviewer' },
  { label: 'Contributor', value: 'contributor' },
];

interface Props {
  projectKey: string;
}

export function RosterTab({ projectKey }: Props) {
  const [members, setMembers] = useState<RosterMember[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<JiraUserSummary[]>([]);
  const [selectedUser, setSelectedUser] = useState<JiraUserSummary | null>(null);
  const [role, setRole] = useState<RosterRole>('guardrail_owner');
  const [ownedPaths, setOwnedPaths] = useState('src/*');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const loadRoster = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const rows = await knoxInvoke<RosterMember[]>('listRosterMembers', { projectKey });
      setMembers(rows);
    } catch (err) {
      setError(formatInvokeError(err));
    } finally {
      setLoading(false);
    }
  }, [projectKey]);

  useEffect(() => {
    void loadRoster();
  }, [loadRoster]);

  const onSearchUsers = async () => {
    setBusy(true);
    setError(null);
    setSearchResults([]);
    try {
      const users = await knoxInvoke<JiraUserSummary[]>('searchAssignableUsers', {
        projectKey,
        query: searchQuery,
      });
      setSearchResults(users);
    } catch (err) {
      setError(formatInvokeError(err));
    } finally {
      setBusy(false);
    }
  };

  const onAddMember = async () => {
    if (!selectedUser) return;
    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      await knoxInvoke<RosterMember>('addRosterMember', {
        projectKey,
        accountId: selectedUser.accountId,
        displayName: selectedUser.displayName,
        avatarUrl: selectedUser.avatarUrl,
        role,
        ownedPaths,
      });
      setSuccess(`Added ${selectedUser.displayName} as ${role}.`);
      setSelectedUser(null);
      setSearchResults([]);
      setSearchQuery('');
      await loadRoster();
    } catch (err) {
      setError(formatInvokeError(err));
    } finally {
      setBusy(false);
    }
  };

  const onRemove = async (accountId: string) => {
    setBusy(true);
    setError(null);
    try {
      await knoxInvoke('removeRosterMember', { projectKey, accountId });
      await loadRoster();
    } catch (err) {
      setError(formatInvokeError(err));
    } finally {
      setBusy(false);
    }
  };

  const tableRows = useMemo(
    () =>
      members.map((member) => ({
        key: member.accountId,
        cells: [
          { key: 'name', content: <Text>{member.displayName}</Text> },
          { key: 'role', content: <Text>{member.role}</Text> },
          { key: 'paths', content: <Text>{member.ownedPaths.join(', ') || '—'}</Text> },
          {
            key: 'actions',
            content: (
              <Button appearance="danger" onClick={() => void onRemove(member.accountId)}>
                Remove
              </Button>
            ),
          },
        ],
      })),
    [members],
  );

  if (loading) {
    return <Spinner label="Loading roster…" />;
  }

  return (
    <Stack space="space.300">
      <Heading as="h2">Knox Roster (Add Users)</Heading>
      <Text>
        Search assignable Jira users, assign a Knox role, and register owned file path
        patterns for guardrail routing.
      </Text>

      {error ? (
        <SectionMessage appearance="error">
          <Text>{error}</Text>
        </SectionMessage>
      ) : null}
      {success ? (
        <SectionMessage appearance="success">
          <Text>{success}</Text>
        </SectionMessage>
      ) : null}

      <Stack space="space.100">
        <Label labelFor="userSearch">Search Jira users</Label>
        <Textfield
          id="userSearch"
          name="userSearch"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
        />
        <Button onClick={() => void onSearchUsers()} isDisabled={busy || !searchQuery.trim()}>
          Search
        </Button>
      </Stack>

      {searchResults.length > 0 ? (
        <Stack space="space.100">
          <Text>Select a user to add:</Text>
          {searchResults.map((user) => (
            <Button
              key={user.accountId}
              appearance={selectedUser?.accountId === user.accountId ? 'primary' : 'default'}
              onClick={() => setSelectedUser(user)}
            >
              {user.displayName}
            </Button>
          ))}
        </Stack>
      ) : null}

      {selectedUser ? (
        <Stack space="space.100">
          <Text>Adding: {selectedUser.displayName}</Text>
          <Label labelFor="rosterRole">Roster role</Label>
          <RadioGroup
            name="rosterRole"
            value={role}
            options={ROLE_OPTIONS}
            onChange={(e) => setRole(e.target.value as RosterRole)}
          />
          <Label labelFor="ownedPaths">Owned path patterns (comma-separated)</Label>
          <Textfield
            id="ownedPaths"
            name="ownedPaths"
            value={ownedPaths}
            onChange={(e) => setOwnedPaths(e.target.value)}
          />
          <Button appearance="primary" onClick={() => void onAddMember()} isDisabled={busy}>
            Add to roster
          </Button>
        </Stack>
      ) : null}

      {busy ? <Spinner label="Updating roster…" /> : null}

      <DynamicTable
        head={{
          cells: [
            { key: 'name', content: 'User', width: 30 },
            { key: 'role', content: 'Role', width: 25 },
            { key: 'paths', content: 'Owned paths', width: 35 },
            { key: 'actions', content: '', width: 10 },
          ],
        }}
        rows={tableRows}
        emptyView={<Text>No roster members yet.</Text>}
      />
    </Stack>
  );
}