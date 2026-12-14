import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { CapabilitySet } from '../../../src/domain/types';
import { DEFAULT_CLIENT_PREFERENCES } from '../lib/preferences';
import { DemoBridgeAdapter } from '../services/demoBridge';
import {
  SETTINGS_TABS,
  SettingsModal,
  filterSettingsTabs,
} from '../components/modals/SettingsModal';

const adminCaps: CapabilitySet = {
  role: 'admin',
  canManageRoster: true,
  canWaiveGuardrail: true,
  canDeleteDecision: true,
  canMutateDecisions: true,
  canCreateTicket: true,
};

describe('SettingsModal (T-B11)', () => {
  it('exposes all 6 Cloud settings tabs and filters them by search query', () => {
    expect(SETTINGS_TABS.map((t) => t.label)).toEqual([
      'Appearance',
      'Graph',
      'Privileges',
      'Ingestion & MCP',
      'Shortcuts',
      'About & Demo',
    ]);

    const all = filterSettingsTabs('');
    expect(all).toHaveLength(6);

    const webhookMatch = filterSettingsTabs('webhook');
    expect(webhookMatch.map((t) => t.id)).toEqual(['ingestion']);

    const demoMatch = filterSettingsTabs('replay tour');
    expect(demoMatch.map((t) => t.id)).toEqual(['about']);

    const noMatch = filterSettingsTabs('nonexistent-xyz');
    expect(noMatch).toHaveLength(0);
  });

  it('renders nothing when closed and renders tab contents when open', () => {
    const bridge = new DemoBridgeAdapter();

    const closed = renderToStaticMarkup(
      React.createElement(SettingsModal, {
        isOpen: false,
        projectKey: 'DEMO',
        bridge,
        preferences: DEFAULT_CLIENT_PREFERENCES,
        onUpdatePreferences: vi.fn(),
        onClose: vi.fn(),
        onReplayTour: vi.fn(),
      }),
    );
    expect(closed).toBe('');

    const privilegesHtml = renderToStaticMarkup(
      React.createElement(SettingsModal, {
        isOpen: true,
        projectKey: 'DEMO',
        bridge,
        preferences: DEFAULT_CLIENT_PREFERENCES,
        capabilities: adminCaps,
        initialTab: 'privileges',
        onUpdatePreferences: vi.fn(),
        onClose: vi.fn(),
        onReplayTour: vi.fn(),
      }),
    );
    expect(privilegesHtml).toContain('Manage Roster');
    expect(privilegesHtml).toContain('Waive Guardrails');
    expect(privilegesHtml).toContain('admin');

    const aboutHtml = renderToStaticMarkup(
      React.createElement(SettingsModal, {
        isOpen: true,
        projectKey: 'DEMO',
        bridge,
        preferences: DEFAULT_CLIENT_PREFERENCES,
        initialTab: 'about',
        onUpdatePreferences: vi.fn(),
        onClose: vi.fn(),
        onReplayTour: vi.fn(),
      }),
    );
    expect(aboutHtml).toContain('Seed Demo Project');
    expect(aboutHtml).toContain('Replay Onboarding Tour');
    expect(aboutHtml).toContain('3.5.0');
    expect(aboutHtml).toContain('aria-label="Knox"');

    const appearanceHtml = renderToStaticMarkup(
      React.createElement(SettingsModal, {
        isOpen: true,
        projectKey: 'DEMO',
        bridge,
        preferences: DEFAULT_CLIENT_PREFERENCES,
        initialTab: 'appearance',
        onUpdatePreferences: vi.fn(),
        onClose: vi.fn(),
        onReplayTour: vi.fn(),
      }),
    );
    expect(appearanceHtml).toContain('Color Theme');
    expect(appearanceHtml).toContain('Accent Color');
    expect(appearanceHtml).toContain('Knox crimson');
  });
});
