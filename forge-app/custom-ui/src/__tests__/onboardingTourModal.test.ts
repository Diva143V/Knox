import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { DemoBridgeAdapter } from '../services/demoBridge';
import {
  ONBOARDING_STEPS,
  OnboardingTourModal,
  seedDemoProjectFromTour,
} from '../components/modals/OnboardingTourModal';

describe('OnboardingTourModal (T-B11)', () => {
  it('defines 4 Atlassian-tailored onboarding steps matching onboarding-loop.md', () => {
    expect(ONBOARDING_STEPS).toHaveLength(4);
    expect(ONBOARDING_STEPS.map((s) => s.title)).toEqual([
      'Decision Graph & Lineage',
      'Guardrails & Issue-Scoped Waivers',
      'Rovo Agent & rovo:mcp',
      'Jira Roster & 1-Click Ticket Assignment',
    ]);
  });

  it('renders nothing when closed and renders step content + Seed Demo CTA on empty projects', () => {
    const bridge = new DemoBridgeAdapter();
    const closed = renderToStaticMarkup(
      React.createElement(OnboardingTourModal, {
        isOpen: false,
        projectKey: 'DEMO',
        bridge,
        onClose: vi.fn(),
      }),
    );
    expect(closed).toBe('');

    const emptyOpen = renderToStaticMarkup(
      React.createElement(OnboardingTourModal, {
        isOpen: true,
        projectKey: 'DEMO',
        bridge,
        isEmptyProject: true,
        onClose: vi.fn(),
      }),
    );
    expect(emptyOpen).toContain('Decision Graph &amp; Lineage');
    expect(emptyOpen).toContain('Step 1 of 4');
    expect(emptyOpen).toContain('Seed Demo Project');

    const step3 = renderToStaticMarkup(
      React.createElement(OnboardingTourModal, {
        isOpen: true,
        projectKey: 'DEMO',
        bridge,
        isEmptyProject: false,
        initialStep: 2,
        onClose: vi.fn(),
      }),
    );
    expect(step3).toContain('Rovo Agent &amp; rovo:mcp');
    expect(step3).toContain('Step 3 of 4');
    expect(step3).not.toContain('Seed Demo Project');
  });

  it('seeds demo data through KnoxUiPort via seedDemoProjectFromTour', async () => {
    const bridge = new DemoBridgeAdapter();
    const result = await seedDemoProjectFromTour(bridge, 'DEMO');
    expect(result.seededCount).toBeGreaterThanOrEqual(0);
    expect(typeof result.alreadySeeded).toBe('boolean');
  });
});
