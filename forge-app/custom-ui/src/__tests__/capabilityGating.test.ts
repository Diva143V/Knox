import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { KnoxDecision, StatusReport } from '../../../src/domain/types';
import { READ_ONLY_CAPABILITIES } from '../lib/capabilities';
import { DemoBridgeAdapter } from '../services/demoBridge';
import { KnoxGraphCanvas } from '../components/graph';
import { QueryView } from '../components/views/QueryView';
import { IngestView } from '../components/views/IngestView';
import { DashboardView } from '../components/views/DashboardView';
import { StatsView } from '../components/views/StatsView';
import { RosterView } from '../components/views/RosterView';
import {
  OnboardingTourModal,
  QuickThoughtModal,
  SettingsModal,
} from '../components/modals';
import { DEFAULT_PREFERENCES } from '../lib/preferences';

const sampleDecision: KnoxDecision = {
  id: 'dec-1',
  projectKey: 'KNOX',
  issueKey: 'KNOX-1',
  actor: 'architect',
  kind: 'decide',
  summary: 'Use Forge SQL',
  rationale: 'Typed schema',
  rejectedAlternatives: [],
  files: ['src/index.ts'],
  tags: ['storage'],
  isCurrent: true,
  isResolved: true,
  createdAt: '2026-01-01T00:00:00.000Z',
};

describe('CapabilitySet UI gating (T-P4)', () => {
  it('disables Thought / Record Thought or Doubt in KnoxGraphCanvas when !canMutateDecisions', () => {
    const emptyHtml = renderToStaticMarkup(
      React.createElement(KnoxGraphCanvas, {
        projectKey: 'KNOX',
        decisions: [],
        relations: [],
        selectedDecisionId: null,
        currentOnly: true,
        capabilities: READ_ONLY_CAPABILITIES,
        onSelectDecision: vi.fn(),
        onOpenQuickThought: vi.fn(),
      }),
    );
    expect(emptyHtml).toMatch(/<button[^>]*disabled=""[^>]*>.*Record Thought or Doubt/s);

    const populatedHtml = renderToStaticMarkup(
      React.createElement(KnoxGraphCanvas, {
        projectKey: 'KNOX',
        decisions: [sampleDecision],
        relations: [],
        selectedDecisionId: null,
        currentOnly: true,
        capabilities: READ_ONLY_CAPABILITIES,
        onSelectDecision: vi.fn(),
        onOpenQuickThought: vi.fn(),
      }),
    );
    expect(populatedHtml).toMatch(/<button[^>]*disabled=""[^>]*>.*Thought<\/button>/s);
  });

  it('disables Record as Note in QueryView when !canMutateDecisions', () => {
    const port = new DemoBridgeAdapter();
    const html = renderToStaticMarkup(
      React.createElement(QueryView, {
        port,
        projectKey: 'KNOX',
        decisions: [sampleDecision],
        initialMode: 'ask',
        initialAnswer: {
          question: 'Why Forge SQL?',
          answer: 'Because [dec-1] says so.',
          citations: [],
          usedRovo: false,
        },
        capabilities: READ_ONLY_CAPABILITIES,
        onSelectDecision: vi.fn(),
      }),
    );
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>.*Record as Note<\/button>/s);
  });

  it('disables Commit Ingest, Import Confluence ADR, and Import Bundle in IngestView when !canMutateDecisions while keeping Preview and Export enabled', () => {
    const port = new DemoBridgeAdapter();
    const html = renderToStaticMarkup(
      React.createElement(IngestView, {
        port,
        projectKey: 'KNOX',
        capabilities: READ_ONLY_CAPABILITIES,
      }),
    );
    const buttonMatch = (label: string) =>
      new RegExp(`<button[^>]*disabled=""[^>]*>(?:(?!</button>).)*${label}`, 's');
    expect(html).toMatch(buttonMatch('Commit Ingest'));
    expect(html).toMatch(buttonMatch('Import Confluence ADR'));
    expect(html).toMatch(buttonMatch('Import Bundle'));
    expect(html).not.toMatch(buttonMatch('Dry-Run Preview'));
    expect(html).not.toMatch(buttonMatch('Export JSON Bundle'));
  });

  it('disables Promote to Doubt / Decision in DashboardView and StatsView when !canMutateDecisions', () => {
    const port = new DemoBridgeAdapter();
    const status: StatusReport = {
      projectKey: 'KNOX',
      totalDecisions: 1,
      currentDecisions: 1,
      openDoubts: 0,
      resolvedDoubts: 0,
      activeGuardrails: 0,
      supersededCount: 0,
      openSessions: 0,
      totalSessions: 1,
      rosterCount: 0,
      byActor: { architect: 1 },
      byKind: { decide: 1 },
      recentActivityByDay: [],
      topFiles: [],
      knowledgeGaps: [
        { query: 'Why no cache?', count: 3, lastAskedAt: '2026-01-01T00:00:00.000Z', emptyReason: 'no_matches' },
      ],
      guardrailHealth: { active: 0, waived: 0, total: 0 },
      ownershipCoverage: { unownedFiles: [], ownerCount: 0 },
    };

    const dashHtml = renderToStaticMarkup(
      React.createElement(DashboardView, {
        port,
        projectKey: 'KNOX',
        decisions: [sampleDecision],
        status,
        capabilities: READ_ONLY_CAPABILITIES,
        onSelectDecision: vi.fn(),
        onNavigate: vi.fn(),
        onPromoteGap: vi.fn(),
      }),
    );
    expect(dashHtml).toMatch(/<button[^>]*disabled=""[^>]*>.*Promote to Doubt \/ Decision/s);

    const statsHtml = renderToStaticMarkup(
      React.createElement(StatsView, {
        port,
        projectKey: 'KNOX',
        decisions: [sampleDecision],
        status,
        capabilities: READ_ONLY_CAPABILITIES,
        onPromoteGap: vi.fn(),
      }),
    );
    expect(statsHtml).toMatch(/<button[^>]*disabled=""[^>]*>.*Promote to Doubt \/ Decision/s);
  });

  it('shows Read-only notice and disables submit in QuickThoughtModal when !canMutateDecisions', () => {
    const port = new DemoBridgeAdapter();
    const html = renderToStaticMarkup(
      React.createElement(QuickThoughtModal, {
        isOpen: true,
        projectKey: 'KNOX',
        bridge: port,
        initialSummary: 'Should we cache?',
        capabilities: READ_ONLY_CAPABILITIES,
        onClose: vi.fn(),
        onSaved: vi.fn(),
      }),
    );
    expect(html).toContain('Read-only');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Record<\/button>/);
  });

  it('disables Apply Pack in RosterView when !canMutateDecisions', () => {
    const port = new DemoBridgeAdapter();
    const html = renderToStaticMarkup(
      React.createElement(RosterView, {
        port,
        projectKey: 'KNOX',
        decisions: [sampleDecision],
        roster: [],
        capabilities: READ_ONLY_CAPABILITIES,
      }),
    );
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>(?:(?!<\/button>).)*Apply Pack/s);
  });

  it('disables Seed Demo Project in SettingsModal and OnboardingTourModal when !canMutateDecisions', () => {
    const port = new DemoBridgeAdapter();
    const settingsHtml = renderToStaticMarkup(
      React.createElement(SettingsModal, {
        isOpen: true,
        projectKey: 'KNOX',
        bridge: port,
        preferences: DEFAULT_PREFERENCES,
        onUpdatePreferences: vi.fn(),
        capabilities: READ_ONLY_CAPABILITIES,
        initialTab: 'about',
        onClose: vi.fn(),
        onReplayTour: vi.fn(),
      }),
    );
    expect(settingsHtml).toMatch(/<button[^>]*disabled=""[^>]*>(?:(?!<\/button>).)*Seed Demo Project/s);

    const tourHtml = renderToStaticMarkup(
      React.createElement(OnboardingTourModal, {
        isOpen: true,
        projectKey: 'KNOX',
        bridge: port,
        isEmptyProject: true,
        capabilities: READ_ONLY_CAPABILITIES,
        onClose: vi.fn(),
      }),
    );
    expect(tourHtml).toMatch(/<button[^>]*disabled=""[^>]*>(?:(?!<\/button>).)*Seed Demo Project/s);
  });
});
