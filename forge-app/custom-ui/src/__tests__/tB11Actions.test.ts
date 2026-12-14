import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  CommandPalette,
  PALETTE_COMMANDS,
  filterPaletteEntries,
} from '../components/CommandPalette';
import { Sidebar } from '../components/layout/Sidebar';

describe('Sidebar & CommandPalette Settings/Tour actions (T-B11)', () => {
  it('exposes Open Cloud Settings and Replay Onboarding Tour in PALETTE_COMMANDS', () => {
    expect(PALETTE_COMMANDS.map((c) => c.id)).toEqual([
      'toggle-current-only',
      'refresh-graph',
      'open-settings',
      'open-tour',
    ]);

    const settingsMatch = filterPaletteEntries('settings', [], true);
    expect(settingsMatch.commands.map((c) => c.id)).toEqual(['open-settings']);

    const tourMatch = filterPaletteEntries('onboarding tour', [], true);
    expect(tourMatch.commands.map((c) => c.id)).toEqual(['open-tour']);
  });

  it('renders Settings and Tour triggers in Sidebar and CommandPalette', () => {
    const sidebarHtml = renderToStaticMarkup(
      React.createElement(Sidebar, {
        activeView: 'graph',
        onSelectView: vi.fn(),
        onRefresh: vi.fn(),
        onOpenPalette: vi.fn(),
        onOpenSettings: vi.fn(),
        onOpenTour: vi.fn(),
        isLoading: false,
      }),
    );
    expect(sidebarHtml).toContain('aria-label="Open settings"');
    expect(sidebarHtml).toContain('aria-label="Open onboarding tour"');

    const paletteHtml = renderToStaticMarkup(
      React.createElement(CommandPalette, {
        open: true,
        onOpenChange: vi.fn(),
        decisions: [],
        currentOnly: true,
        onSelectView: vi.fn(),
        onToggleCurrentOnly: vi.fn(),
        onRefresh: vi.fn(),
        onSelectDecision: vi.fn(),
        onOpenSettings: vi.fn(),
        onOpenTour: vi.fn(),
      }),
    );
    expect(paletteHtml).toContain('Open Cloud Settings');
    expect(paletteHtml).toContain('Replay Onboarding Tour');
  });
});
