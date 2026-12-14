import ForgeReconciler, {
  Button,
  Heading,
  Inline,
  Link,
  Label,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  Textfield,
  useProductContext,
} from '@forge/react';
import React, { useCallback, useEffect, useState } from 'react';
import type {
  CapabilitySet,
  CreatedJiraIssue,
  GuardrailCheckResult,
  KnoxDecision,
  RosterMember,
} from '../domain/types';
import { formatInvokeError } from './components/invokeError';
import {
  extractIssueKeyFromContext,
  extractProjectKeyFromContext,
  knoxInvoke,
} from './components/knoxInvoke';

interface IssuePanelContext {
  decisions: KnoxDecision[];
  openDoubts: KnoxDecision[];
  guardrails: GuardrailCheckResult;
  capabilities?: CapabilitySet;
}

const READ_ONLY_CAPABILITIES: CapabilitySet = {
  role: 'viewer',
  canManageRoster: false,
  canWaiveGuardrail: false,
  canDeleteDecision: false,
  canMutateDecisions: false,
  canCreateTicket: false,
};

function useIssueKeys() {
  const ctx = useProductContext();
  return {
    issueKey: extractIssueKeyFromContext(ctx),
    projectKey: extractProjectKeyFromContext(ctx),
  };
}

const App = () => {
  const { issueKey, projectKey } = useIssueKeys();
  const [context, setContext] = useState<IssuePanelContext | null>(null);
  const [resolutionNotes, setResolutionNotes] = useState<Record<string, string>>({});
  const [waiveReasons, setWaiveReasons] = useState<Record<string, string>>({});
  const [supersedeSummaries, setSupersedeSummaries] = useState<Record<string, string>>({});
  const [assignees, setAssignees] = useState<Record<string, RosterMember | null>>({});
  const [createdTickets, setCreatedTickets] = useState<Record<string, CreatedJiraIssue>>({});
  const [defaultIssueType, setDefaultIssueType] = useState('Task');
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [suggestionNotice, setSuggestionNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!projectKey || !issueKey) return;
    setLoading(true);
    setError(null);
    try {
      const [data, projectMeta] = await Promise.all([
        knoxInvoke<IssuePanelContext>('loadIssueContext', {
          projectKey,
          issueKey,
        }),
        knoxInvoke<{ issueTypes: string[] }>('getProjectIssueTypes', {
          projectKey,
        }).catch(() => ({ issueTypes: ['Task'] })),
      ]);
      setContext(data);
      if (projectMeta.issueTypes.length > 0) {
        setDefaultIssueType(projectMeta.issueTypes[0]!);
      }

      const suggestionResults = await Promise.allSettled(
        data.openDoubts.map(async (doubt) => ({
          doubtId: doubt.id,
          match: await knoxInvoke<RosterMember | null>('suggestAssignee', {
            projectKey,
            decisionId: doubt.id,
          }),
        })),
      );
      const assigneeMap: Record<string, RosterMember | null> = {};
      let failedSuggestions = 0;
      for (let i = 0; i < suggestionResults.length; i++) {
        const result = suggestionResults[i]!;
        const doubtId = data.openDoubts[i]!.id;
        if (result.status === 'fulfilled') {
          assigneeMap[result.value.doubtId] = result.value.match;
        } else {
          assigneeMap[doubtId] = null;
          failedSuggestions += 1;
        }
      }
      setAssignees(assigneeMap);
      setSuggestionNotice(
        failedSuggestions > 0
          ? `Could not load assignee suggestions for ${failedSuggestions} open doubt(s). You can still resolve doubts or create tickets.`
          : null,
      );
    } catch (err) {
      setError(formatInvokeError(err));
      setContext(null);
    } finally {
      setLoading(false);
    }
  }, [issueKey, projectKey]);

  useEffect(() => {
    void load();
  }, [load]);

  const onResolveDoubt = async (decisionId: string) => {
    if (!projectKey) return;
    const resolutionNote = (resolutionNotes[decisionId] ?? '').trim();
    if (!resolutionNote) {
      setError('Enter a resolution note before resolving the doubt.');
      return;
    }
    setBusyId(decisionId);
    setError(null);
    try {
      await knoxInvoke('resolveDoubt', { projectKey, decisionId, resolutionNote });
      setResolutionNotes((notes) => {
        const next = { ...notes };
        delete next[decisionId];
        return next;
      });
      await load();
    } catch (err) {
      setError(formatInvokeError(err));
    } finally {
      setBusyId(null);
    }
  };

  const onCreateFollowUp = async (decisionId: string) => {
    if (!projectKey) return;
    setBusyId(decisionId);
    setError(null);
    try {
      const issue = await knoxInvoke<CreatedJiraIssue>('createFollowUpTicket', {
        projectKey,
        decisionId,
        issueType: defaultIssueType,
        assigneeAccountId: assignees[decisionId]?.accountId ?? null,
      });
      setCreatedTickets((prev) => ({ ...prev, [decisionId]: issue }));
    } catch (err) {
      setError(formatInvokeError(err));
    } finally {
      setBusyId(null);
    }
  };

  const onWaiveGuardrail = async (decisionId: string) => {
    if (!projectKey || !issueKey) return;
    const waiveReason = (waiveReasons[decisionId] ?? '').trim();
    if (!waiveReason) {
      setError('Enter a waive reason before waiving the guardrail.');
      return;
    }
    setBusyId(decisionId);
    setError(null);
    try {
      await knoxInvoke('waiveGuardrail', {
        projectKey,
        decisionId,
        waiveReason,
        issueKey,
      });
      setWaiveReasons((prev) => {
        const next = { ...prev };
        delete next[decisionId];
        return next;
      });
      await load();
    } catch (err) {
      setError(formatInvokeError(err));
    } finally {
      setBusyId(null);
    }
  };

  const onReassignIssue = async (decisionId: string, accountId: string) => {
    if (!projectKey || !issueKey || !accountId) return;
    setBusyId(decisionId);
    setError(null);
    try {
      await knoxInvoke('reassignIssue', {
        projectKey,
        issueKey,
        assigneeAccountId: accountId,
      });
      await load();
    } catch (err) {
      setError(formatInvokeError(err));
    } finally {
      setBusyId(null);
    }
  };

  const onSupersedeDecision = async (decisionId: string) => {
    if (!projectKey || !issueKey) return;
    const summary = (supersedeSummaries[decisionId] ?? '').trim();
    if (!summary) {
      setError('Enter a new summary before superseding this decision.');
      return;
    }
    setBusyId(decisionId);
    setError(null);
    try {
      await knoxInvoke('supersedeDecision', {
        projectKey,
        supersedesId: decisionId,
        summary,
        issueKey,
      });
      setSupersedeSummaries((prev) => {
        const next = { ...prev };
        delete next[decisionId];
        return next;
      });
      await load();
    } catch (err) {
      setError(formatInvokeError(err));
    } finally {
      setBusyId(null);
    }
  };

  if (!projectKey || !issueKey) {
    return <Spinner label="Loading Jira issue context…" />;
  }

  if (loading) {
    return <Spinner label="Loading Knox issue context…" />;
  }

  const decisions = context?.decisions ?? [];
  const openDoubts = context?.openDoubts ?? [];
  const guardrails = context?.guardrails;
  const caps = context?.capabilities ?? READ_ONLY_CAPABILITIES;

  return (
    <Stack space="space.300">
      <Heading as="h2">Knox issue context</Heading>
      <Text>
        {`Decision memory, guardrails, and follow-up actions for ${issueKey} in ${projectKey}.`}
      </Text>

      {error ? (
        <SectionMessage appearance="error">
          <Text>{error}</Text>
        </SectionMessage>
      ) : null}

      {suggestionNotice ? (
        <SectionMessage appearance="information">
          <Text>{suggestionNotice}</Text>
        </SectionMessage>
      ) : null}

      {guardrails && guardrails.findings.length > 0 ? (
        <Stack space="space.150">
          <Heading as="h3">Guardrail alerts</Heading>
          {guardrails.findings.map((finding) => (
            <SectionMessage
              key={finding.decision.id}
              appearance={finding.severity === 'blocker' ? 'error' : 'warning'}
            >
              <Stack space="space.050">
                <Text>
                  {`[${finding.severity}] ${finding.decision.summary}`}
                </Text>
                <Text>{finding.reason}</Text>
                {finding.decision.kind === 'guardrail' ? (
                  <Stack space="space.050">
                    <Label labelFor={`waive-${finding.decision.id}`}>Waive reason</Label>
                    <Textfield
                      id={`waive-${finding.decision.id}`}
                      name={`waive-${finding.decision.id}`}
                      value={waiveReasons[finding.decision.id] ?? ''}
                      onChange={(e) =>
                        setWaiveReasons((prev) => ({
                          ...prev,
                          [finding.decision.id]: e.target.value,
                        }))
                      }
                    />
                    <Button
                      appearance="warning"
                      onClick={() => void onWaiveGuardrail(finding.decision.id)}
                      isDisabled={busyId === finding.decision.id || !caps.canWaiveGuardrail}
                    >
                      Waive guardrail
                    </Button>
                  </Stack>
                ) : null}
              </Stack>
            </SectionMessage>
          ))}
        </Stack>
      ) : (
        <SectionMessage appearance="success">
          <Text>No active guardrail blockers for files linked to this issue.</Text>
        </SectionMessage>
      )}

      <Stack space="space.150">
        <Heading as="h3">Linked decisions</Heading>
        {decisions.length === 0 ? (
          <SectionMessage appearance="information">
            <Text>No Knox decisions are linked to this issue yet.</Text>
          </SectionMessage>
        ) : (
          decisions.map((decision) => (
            <Stack key={decision.id} space="space.100">
              <Text>
                {`[${decision.kind}] ${decision.summary}`}
                {decision.kind === 'doubt' && !decision.isResolved ? ' (open)' : ''}
              </Text>
              {decision.rationale ? <Text>{`Rationale: ${decision.rationale}`}</Text> : null}
              {decision.rejectedAlternatives.length > 0 ? (
                <Text>
                  {`Rejected: ${decision.rejectedAlternatives.join('; ')}`}
                </Text>
              ) : null}
              {decision.files.length > 0 ? (
                <Text>{`Files: ${decision.files.join(', ')}`}</Text>
              ) : null}
              {decision.isCurrent ? (
                <Stack space="space.050">
                  <Label labelFor={`supersede-${decision.id}`}>Supersede with new decision summary</Label>
                  <Textfield
                    id={`supersede-${decision.id}`}
                    name={`supersede-${decision.id}`}
                    value={supersedeSummaries[decision.id] ?? ''}
                    onChange={(e) =>
                      setSupersedeSummaries((prev) => ({
                        ...prev,
                        [decision.id]: e.target.value,
                      }))
                    }
                  />
                  <Button
                    appearance="default"
                    onClick={() => void onSupersedeDecision(decision.id)}
                    isDisabled={busyId === decision.id || !caps.canMutateDecisions}
                  >
                    Supersede
                  </Button>
                </Stack>
              ) : null}
            </Stack>
          ))
        )}
      </Stack>

      <Stack space="space.150">
        <Heading as="h3">Open doubts</Heading>
        {openDoubts.length === 0 ? (
          <SectionMessage appearance="information">
            <Text>No open doubts on this issue.</Text>
          </SectionMessage>
        ) : (
          openDoubts.map((doubt) => {
            const created = createdTickets[doubt.id];
            const suggested = assignees[doubt.id];
            const busy = busyId === doubt.id;
            return (
              <Stack key={doubt.id} space="space.100">
                <Text>{doubt.summary}</Text>
                <Label labelFor={`resolve-${doubt.id}`}>Resolution note</Label>
                <Textfield
                  id={`resolve-${doubt.id}`}
                  name={`resolve-${doubt.id}`}
                  value={resolutionNotes[doubt.id] ?? ''}
                  onChange={(e) =>
                    setResolutionNotes((notes) => ({
                      ...notes,
                      [doubt.id]: e.target.value,
                    }))
                  }
                />
                <Inline space="space.100">
                  <Button
                    appearance="primary"
                    onClick={() => void onResolveDoubt(doubt.id)}
                    isDisabled={busy || !caps.canMutateDecisions}
                  >
                    Resolve doubt
                  </Button>
                  <Button
                    appearance="default"
                    onClick={() => void onCreateFollowUp(doubt.id)}
                    isDisabled={busy || !caps.canCreateTicket}
                  >
                    Create &amp; assign follow-up ticket
                  </Button>
                  {suggested ? (
                    <Button
                      appearance="subtle"
                      onClick={() => void onReassignIssue(doubt.id, suggested.accountId)}
                      isDisabled={busy || !caps.canCreateTicket}
                    >
                      Reassign this issue to {suggested.displayName}
                    </Button>
                  ) : null}
                </Inline>
                <Text>
                  Suggested assignee:{' '}
                  {suggested
                    ? `${suggested.displayName} (${suggested.role})`
                    : 'No roster match — ticket will be unassigned'}
                </Text>
                {busy ? <Spinner label="Updating Knox / Jira…" /> : null}
                {created ? (
                  <SectionMessage appearance="success">
                    <Stack space="space.050">
                      <Text>Created {created.key}</Text>
                      <Link href={created.url} openNewTab>
                        Open {created.key}
                      </Link>
                    </Stack>
                  </SectionMessage>
                ) : null}
              </Stack>
            );
          })
        )}
      </Stack>

      <Button appearance="subtle" onClick={() => void load()} isDisabled={busyId !== null}>
        Refresh issue context
      </Button>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);