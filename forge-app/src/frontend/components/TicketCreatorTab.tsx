import {
  Button,
  Heading,
  Inline,
  Link,
  SectionMessage,
  Spinner,
  Stack,
  Text,
} from '@forge/react';
import React, { useCallback, useEffect, useState } from 'react';
import type {
  CreatedJiraIssue,
  KnoxDecision,
  RosterMember,
} from '../../domain/types';
import { formatInvokeError } from './invokeError';
import { knoxInvoke } from './knoxInvoke';

interface Props {
  projectKey: string;
}

export function TicketCreatorTab({ projectKey }: Props) {
  const [decisions, setDecisions] = useState<KnoxDecision[]>([]);
  const [rosterMembers, setRosterMembers] = useState<RosterMember[]>([]);
  const [issueTypes, setIssueTypes] = useState<string[]>(['Task']);
  const [selectedDecisionId, setSelectedDecisionId] = useState<string | null>(null);
  const [issueType, setIssueType] = useState('Task');
  const [suggested, setSuggested] = useState<RosterMember | null>(null);
  const [assigneeAccountId, setAssigneeAccountId] = useState<string | null>(null);
  const [created, setCreated] = useState<CreatedJiraIssue | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refreshAssignee = async (decisionId: string) => {
    const match = await knoxInvoke<RosterMember | null>('suggestAssignee', {
      projectKey,
      decisionId,
    });
    setSuggested(match?.accountId ? match : null);
    setAssigneeAccountId(match?.accountId ?? null);
  };

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [rows, project, members] = await Promise.all([
        knoxInvoke<KnoxDecision[]>('listDecisions', { projectKey }),
        knoxInvoke<{ issueTypes: string[] }>('getProjectIssueTypes', { projectKey }),
        knoxInvoke<RosterMember[]>('listRosterMembers', { projectKey }),
      ]);
      setDecisions(rows);
      setRosterMembers(members);
      if (project.issueTypes.length > 0) {
        setIssueTypes(project.issueTypes);
        setIssueType(project.issueTypes[0]!);
      }
      if (rows.length > 0) {
        const firstId = rows[0]!.id;
        setSelectedDecisionId(firstId);
        await refreshAssignee(firstId);
      }
    } catch (err) {
      setError(formatInvokeError(err));
    } finally {
      setLoading(false);
    }
  }, [projectKey]);

  useEffect(() => {
    void load();
  }, [load]);

  const onDecisionChange = async (decisionId: string) => {
    setSelectedDecisionId(decisionId);
    setCreated(null);
    setBusy(true);
    setError(null);
    try {
      await refreshAssignee(decisionId);
    } catch (err) {
      setError(formatInvokeError(err));
      setSuggested(null);
      setAssigneeAccountId(null);
    } finally {
      setBusy(false);
    }
  };

  const onCreate = async () => {
    if (!selectedDecisionId) return;
    setBusy(true);
    setError(null);
    setCreated(null);
    try {
      const issue = await knoxInvoke<CreatedJiraIssue>('createTicketFromDecision', {
        projectKey,
        decisionId: selectedDecisionId,
        issueType,
        assigneeAccountId,
      });
      setCreated(issue);
    } catch (err) {
      setError(formatInvokeError(err));
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return <Spinner label="Loading ticket creator…" />;
  }

  return (
    <Stack space="space.300">
      <Heading as="h2">Create &amp; Assign Ticket</Heading>
      <Text>
        Draft a Jira issue from Knox decision memory with auto-suggested roster assignee
        (editable before create).
      </Text>

      {error ? (
        <SectionMessage appearance="error">
          <Text>{error}</Text>
        </SectionMessage>
      ) : null}

      {decisions.length === 0 ? (
        <SectionMessage appearance="information">
          <Text>Record or seed decisions first, then create follow-up tickets from here.</Text>
        </SectionMessage>
      ) : (
        <Stack space="space.200">
          <Text>Source decision or doubt</Text>
          <Stack space="space.050">
            {decisions.map((d) => (
              <Button
                key={d.id}
                appearance={selectedDecisionId === d.id ? 'primary' : 'default'}
                onClick={() => void onDecisionChange(d.id)}
                isDisabled={busy}
              >
                {`[${d.kind}] ${d.summary}`}
              </Button>
            ))}
          </Stack>

          <Text>Jira issue type</Text>
          <Inline space="space.050">
            {issueTypes.map((t) => (
              <Button
                key={t}
                appearance={issueType === t ? 'primary' : 'default'}
                onClick={() => setIssueType(t)}
                isDisabled={busy}
              >
                {t}
              </Button>
            ))}
          </Inline>

          <Text>
            Suggested assignee:{' '}
            {suggested?.displayName
              ? `${suggested.displayName} (${suggested.role})`
              : 'No roster match — ticket will be unassigned'}
          </Text>

          <Text>Assignee (override)</Text>
          <Inline space="space.050">
            <Button
              appearance={assigneeAccountId === null ? 'primary' : 'default'}
              onClick={() => setAssigneeAccountId(null)}
              isDisabled={busy}
            >
              Unassigned
            </Button>
            {rosterMembers.map((member) => (
              <Button
                key={member.accountId}
                appearance={assigneeAccountId === member.accountId ? 'primary' : 'default'}
                onClick={() => setAssigneeAccountId(member.accountId)}
                isDisabled={busy}
              >
                {`${member.displayName} (${member.role})`}
              </Button>
            ))}
          </Inline>

          <Button appearance="primary" onClick={() => void onCreate()} isDisabled={busy}>
            Create &amp; assign ticket
          </Button>
        </Stack>
      )}

      {busy ? <Spinner label="Talking to Jira…" /> : null}

      {created ? (
        <SectionMessage appearance="success">
          <Stack space="space.100">
            <Text>Created {created.key}</Text>
            <Link href={created.url} openNewTab>
              Open {created.key} in Jira
            </Link>
          </Stack>
        </SectionMessage>
      ) : null}
    </Stack>
  );
}