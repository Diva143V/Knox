import {
  Button,
  Heading,
  Inline,
  Label,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  Textfield,
} from '@forge/react';
import React, { useCallback, useEffect, useState } from 'react';
import type { KnoxDecision, TraceResult } from '../../domain/types';
import { parseConfluencePageId } from '../../domain/confluenceUrl';
import { formatInvokeError } from './invokeError';
import { knoxInvoke } from './knoxInvoke';

interface Props {
  projectKey: string;
}

export function DecisionsLineageTab({ projectKey }: Props) {
  const [decisions, setDecisions] = useState<KnoxDecision[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [trace, setTrace] = useState<TraceResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pageId, setPageId] = useState('');
  const [seedMessage, setSeedMessage] = useState<string | null>(null);

  const loadDecisions = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const rows = await knoxInvoke<KnoxDecision[]>('listDecisions', { projectKey });
      setDecisions(rows);
      if (rows.length > 0) {
        setSelectedId((current) => current ?? rows[0]!.id);
      }
    } catch (err) {
      setError(formatInvokeError(err));
    } finally {
      setLoading(false);
    }
  }, [projectKey]);

  useEffect(() => {
    void loadDecisions();
  }, [loadDecisions]);

  const loadLineage = async (decisionId: string) => {
    setSelectedId(decisionId);
    setBusy(true);
    setError(null);
    try {
      const result = await knoxInvoke<TraceResult>('traceLineage', {
        projectKey,
        decisionId,
      });
      setTrace(result);
    } catch (err) {
      setError(formatInvokeError(err));
      setTrace(null);
    } finally {
      setBusy(false);
    }
  };

  const onSeedDemo = async () => {
    setBusy(true);
    setSeedMessage(null);
    setError(null);
    try {
      const result = await knoxInvoke<{ seededCount: number; alreadySeeded: boolean }>(
        'seedDemoData',
        { projectKey },
      );
      setSeedMessage(
        result.alreadySeeded
          ? 'Demo data was already seeded for this project.'
          : `Seeded ${result.seededCount} demo decisions.`,
      );
      await loadDecisions();
    } catch (err) {
      setError(formatInvokeError(err));
    } finally {
      setBusy(false);
    }
  };

  const onImportAdr = async () => {
    if (!pageId.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const imported = await knoxInvoke<KnoxDecision>('importConfluenceAdr', {
        projectKey,
        pageId: parseConfluencePageId(pageId),
        actor: 'project-page',
      });
      setPageId('');
      await loadDecisions();
      await loadLineage(imported.id);
    } catch (err) {
      setError(formatInvokeError(err));
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return <Spinner label="Loading Knox decisions…" />;
  }

  return (
    <Stack space="space.300">
      <Heading as="h2">Decisions &amp; Lineage</Heading>
      <Text>
        Browse project memory, trace causal ancestors and descendants, import Confluence
        ADRs, or seed the Codegeist demo graph.
      </Text>

      {error ? (
        <SectionMessage appearance="error">
          <Text>{error}</Text>
        </SectionMessage>
      ) : null}
      {seedMessage ? (
        <SectionMessage appearance="success">
          <Text>{seedMessage}</Text>
        </SectionMessage>
      ) : null}

      <Inline space="space.100">
        <Button appearance="primary" onClick={onSeedDemo} isDisabled={busy}>
          Seed Demo Data
        </Button>
        <Stack space="space.050">
          <Label labelFor="confluencePageId">Confluence page ID</Label>
          <Textfield
            id="confluencePageId"
            name="confluencePageId"
            value={pageId}
            onChange={(e) => setPageId(e.target.value)}
          />
        </Stack>
        <Button onClick={onImportAdr} isDisabled={busy || !pageId.trim()}>
          Import ADR
        </Button>
      </Inline>

      {decisions.length === 0 ? (
        <SectionMessage appearance="information">
          <Text>No decisions yet — seed demo data or import a Confluence ADR to begin.</Text>
        </SectionMessage>
      ) : (
        <Stack space="space.200">
          {decisions.map((decision) => (
            <Stack key={decision.id} space="space.100">
              <Inline space="space.100" alignBlock="center">
                <Button
                  appearance={selectedId === decision.id ? 'primary' : 'default'}
                  onClick={() => void loadLineage(decision.id)}
                  isDisabled={busy}
                >
                  Trace lineage
                </Button>
                <Text>
                  [{decision.kind}]
                  {!decision.isCurrent ? ' (superseded)' : ''}
                  {decision.kind === 'doubt' && !decision.isResolved ? ' (open)' : ''}{' '}
                  {decision.summary}
                </Text>
              </Inline>
              {decision.rationale ? <Text>Rationale: {decision.rationale}</Text> : null}
              {decision.rejectedAlternatives.length > 0 ? (
                <Text>
                  Rejected: {decision.rejectedAlternatives.join('; ')}
                </Text>
              ) : null}
              {decision.files.length > 0 ? (
                <Text>Files: {decision.files.join(', ')}</Text>
              ) : null}
            </Stack>
          ))}
        </Stack>
      )}

      {busy ? <Spinner label="Working…" /> : null}

      {trace ? (
        <Stack space="space.200">
          <Heading as="h3">Lineage for {trace.root.summary}</Heading>
          <Text>
            Ancestors ({trace.ancestors.length}):{' '}
            {trace.ancestors.length > 0
              ? trace.ancestors.map((d) => d.summary).join(' → ')
              : 'none'}
          </Text>
          <Text>
            Descendants ({trace.descendants.length}):{' '}
            {trace.descendants.length > 0
              ? trace.descendants.map((d) => d.summary).join(' → ')
              : 'none'}
          </Text>
        </Stack>
      ) : null}
    </Stack>
  );
}