import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Compass,
  Database,
  Info,
  Keyboard,
  Network,
  Palette,
  PlugZap,
  Search,
  Settings,
  ShieldCheck,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import type { KnoxCapabilities } from '../../../../src/domain/authPolicy';
import {
  ACCENT_PRESETS,
  MAX_NODE_SPACING,
  MIN_NODE_SPACING,
  type ClientPreferences,
  type LayoutDirection,
  type ThemePreference,
} from '../../lib/preferences';
import { KnoxLogo } from '../ui/KnoxLogo';
import type { KnoxUiPort, WebhookInfoPayload } from '../../services/port';
import type { ToastVariant } from '../layout/shellState';
import { useResolvedWorkspace } from '../../context/KnoxWorkspace';

export type SettingsTabId =
  | 'appearance'
  | 'graph'
  | 'privileges'
  | 'ingestion'
  | 'shortcuts'
  | 'about';

export interface SettingsTabDef {
  id: SettingsTabId;
  label: string;
  keywords: string;
}

export const SETTINGS_TABS: readonly SettingsTabDef[] = [
  {
    id: 'appearance',
    label: 'Appearance',
    keywords: 'theme dark graphite vault compact density ui layout',
  },
  {
    id: 'graph',
    label: 'Graph',
    keywords: 'cards cosmos direction lr tb spacing file nodes physics',
  },
  {
    id: 'privileges',
    label: 'Privileges',
    keywords: 'rbac permissions role capabilities admin roster waive delete ticket',
  },
  {
    id: 'ingestion',
    label: 'Ingestion & MCP',
    keywords: 'webhook github rovo mcp tools zero egress runs on atlassian',
  },
  {
    id: 'shortcuts',
    label: 'Shortcuts',
    keywords: 'keyboard hotkey cmd k palette views refresh escape',
  },
  {
    id: 'about',
    label: 'About & Demo',
    keywords: 'version 3.2.0 seed demo project replay tour onboarding',
  },
] as const;

export function filterSettingsTabs(query: string): SettingsTabDef[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...SETTINGS_TABS];
  return SETTINGS_TABS.filter((tab) =>
    `${tab.label} ${tab.keywords} ${tab.id}`.toLowerCase().includes(q),
  );
}

const TAB_ICONS: Record<SettingsTabId, typeof Settings> = {
  appearance: Palette,
  graph: Network,
  privileges: ShieldCheck,
  ingestion: PlugZap,
  shortcuts: Keyboard,
  about: Info,
};

const SHORTCUT_ITEMS: Array<{ keys: string; description: string }> = [
  { keys: '⌘K / Ctrl+K', description: 'Open Command Palette' },
  { keys: '1 – 7', description: 'Switch between Workspace Views' },
  { keys: 'C', description: 'Toggle Current Only lineage filter' },
  { keys: 'R', description: 'Refresh Project Graph from Forge' },
  { keys: 'Esc', description: 'Close active modal or inspector' },
];

export interface SettingsModalProps {
  isOpen: boolean;
  projectKey?: string;
  bridge?: KnoxUiPort;
  preferences: ClientPreferences;
  onUpdatePreferences: (patch: Partial<ClientPreferences>) => void;
  capabilities?: KnoxCapabilities | null;
  webhookInfo?: WebhookInfoPayload | null;
  initialTab?: SettingsTabId;
  onClose: () => void;
  onReplayTour: () => void;
  onSeeded?: (result: { seededCount: number; alreadySeeded: boolean }) => void;
  onToast?: (message: string, variant?: ToastVariant) => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  isOpen,
  projectKey: projectKeyProp,
  bridge: bridgeProp,
  preferences,
  onUpdatePreferences,
  capabilities: capabilitiesProp,
  webhookInfo: initialWebhookInfoProp,
  initialTab = 'appearance',
  onClose,
  onReplayTour,
  onSeeded: onSeededProp,
  onToast: onToastProp,
}) => {
  const {
    port: bridge,
    projectKey,
    workspaceCapabilities,
    webhookInfo: resolvedWebhookInfo,
    refreshWorkspace,
    onToast,
  } = useResolvedWorkspace('SettingsModal', {
    port: bridgeProp,
    projectKey: projectKeyProp,
    onToast: onToastProp,
  });
  const capabilities =
    capabilitiesProp !== undefined ? capabilitiesProp : workspaceCapabilities;
  const initialWebhookInfo =
    initialWebhookInfoProp !== undefined ? initialWebhookInfoProp : resolvedWebhookInfo;
  const onSeeded = onSeededProp ?? refreshWorkspace;
  const [searchQuery, setSearchQuery] = useState('');
  const [activeTab, setActiveTab] = useState<SettingsTabId>(initialTab);
  const [seeding, setSeeding] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [webhookInfo, setWebhookInfo] = useState<WebhookInfoPayload | null>(initialWebhookInfo);

  useEffect(() => {
    if (isOpen) {
      setActiveTab(initialTab);
      setSearchQuery('');
    }
  }, [isOpen, initialTab]);

  useEffect(() => {
    if (!isOpen || initialWebhookInfo) return;
    let cancelled = false;
    bridge
      .getWebhookInfo()
      .then((info) => {
        if (!cancelled) setWebhookInfo(info);
      })
      .catch(() => {
        // Non-fatal in preview/demo mode.
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, bridge, initialWebhookInfo]);

  const filteredTabs = useMemo(() => filterSettingsTabs(searchQuery), [searchQuery]);
  const effectiveTab = useMemo<SettingsTabId | null>(() => {
    if (filteredTabs.length === 0) return null;
    return filteredTabs.some((t) => t.id === activeTab) ? activeTab : filteredTabs[0].id;
  }, [filteredTabs, activeTab]);

  if (!isOpen) return null;

  const handleSeedDemo = async () => {
    setSeeding(true);
    try {
      const result = await bridge.seedDemoData(projectKey);
      onSeeded?.(result);
      onToast?.(
        result.alreadySeeded
          ? 'Demo project data is already loaded.'
          : `Seeded ${result.seededCount} demo decisions for ${projectKey}.`,
        'success',
      );
    } catch (err) {
      onToast?.(
        err instanceof Error ? err.message : 'Failed to seed demo project.',
        'error',
      );
    } finally {
      setSeeding(false);
    }
  };

  const handleClearDemo = async () => {
    setClearing(true);
    try {
      const result = await bridge.clearDemoData(projectKey);
      onSeeded?.({ seededCount: 0, alreadySeeded: false });
      onToast?.(
        result.deletedCount === 0 && result.removedRosterCount === 0
          ? 'No sample data found to delete.'
          : `Deleted ${result.deletedCount} sample entries for ${projectKey}.`,
        'success',
      );
    } catch (err) {
      onToast?.(
        err instanceof Error ? err.message : 'Failed to delete sample data.',
        'error',
      );
    } finally {
      setClearing(false);
    }
  };

  const capabilityRows: Array<{ label: string; allowed: boolean }> = capabilities
    ? [
        { label: 'Manage Roster', allowed: capabilities.canManageRoster },
        { label: 'Waive Guardrails', allowed: capabilities.canWaiveGuardrails },
        { label: 'Delete Decisions', allowed: capabilities.canDeleteDecisions },
        { label: 'Mutate Decisions', allowed: capabilities.canMutateDecisions },
        { label: 'Create & Assign Tickets', allowed: capabilities.canCreateTicket },
      ]
    : [];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Knox Cloud Settings"
      onKeyDown={(e) => {
        if (e.key === 'Escape') onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--overlay)] p-4"
    >
      <div className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--popover)] shadow-md">
        <div className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--card)] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Settings className="size-4 text-[var(--primary)]" aria-hidden />
            <h2 className="text-sm font-semibold text-[var(--foreground)]">
              Cloud Settings · {projectKey}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="cursor-pointer rounded-sm p-1 text-[var(--muted-foreground)] transition-colors hover:text-[var(--foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="flex items-center border-b border-[var(--border)] bg-[var(--card)]/50 px-4 py-2">
          <Search className="mr-2 size-3.5 shrink-0 text-[var(--muted-foreground)]" aria-hidden />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search settings (e.g. webhook, spacing, rbac, tour)…"
            aria-label="Search settings"
            className="w-full bg-transparent text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:outline-none"
          />
        </div>

        <div className="flex min-h-[340px] flex-1 flex-col overflow-hidden sm:flex-row">
          <nav
            aria-label="Settings sections"
            className="flex shrink-0 gap-1 overflow-x-auto border-b border-[var(--border)] bg-[var(--sidebar)] p-2 sm:w-48 sm:flex-col sm:border-r sm:border-b-0"
          >
            {filteredTabs.map((tab) => {
              const Icon = TAB_ICONS[tab.id];
              const isSelected = effectiveTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  aria-current={isSelected ? 'page' : undefined}
                  className={`flex shrink-0 cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 text-left text-xs transition-colors ${
                    isSelected
                      ? 'bg-[var(--primary-muted)] font-semibold text-[var(--foreground)]'
                      : 'text-[var(--muted-foreground)] hover:bg-white/[0.04] hover:text-[var(--foreground)]'
                  }`}
                >
                  <Icon className="size-3.5 shrink-0" aria-hidden />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </nav>

          <div className="flex-1 overflow-y-auto p-5 text-xs">
            {effectiveTab === null && (
              <div className="py-10 text-center text-[var(--muted-foreground)]">
                No settings matched &ldquo;{searchQuery}&rdquo;.
              </div>
            )}

            {effectiveTab === 'appearance' && (
              <div className="space-y-4">
                <div>
                  <h3 className="text-sm font-semibold text-[var(--foreground)]">Appearance</h3>
                  <p className="mt-0.5 text-[var(--muted-foreground)]">
                    Configure workspace density and Forge Custom UI theme defaults.
                  </p>
                </div>

                <div className="flex items-center justify-between rounded-md border border-[var(--border)] bg-[var(--card)] p-3">
                  <div>
                    <div className="font-medium text-[var(--foreground)]">Compact Density</div>
                    <div className="text-[11px] text-[var(--muted-foreground)]">
                      Tighter spacing in decision cards, tables, and inspector panels.
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={preferences.compactDensity}
                    onClick={() =>
                      onUpdatePreferences({ compactDensity: !preferences.compactDensity })
                    }
                    className={`cursor-pointer rounded-full px-2.5 py-1 font-mono text-[11px] font-semibold transition-colors ${
                      preferences.compactDensity
                        ? 'bg-[var(--primary)] text-[var(--primary-foreground)]'
                        : 'border border-[var(--border)] bg-[var(--background)] text-[var(--muted-foreground)]'
                    }`}
                  >
                    {preferences.compactDensity ? 'ON' : 'OFF'}
                  </button>
                </div>

                {/* Color Theme */}
                <div className="flex flex-col justify-between gap-3 rounded-md border border-[var(--border)] bg-[var(--card)] p-3 sm:flex-row sm:items-center">
                  <div>
                    <div className="font-medium text-[var(--foreground)]">Color Theme</div>
                    <div className="text-[11px] text-[var(--muted-foreground)]">
                      Switch between Graphite Vault (Dark), Graphite Light, or OS system theme.
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {(['dark', 'light', 'system'] as ThemePreference[]).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => onUpdatePreferences({ theme: mode })}
                        className={`cursor-pointer rounded-md border px-3 py-1.5 text-xs font-medium capitalize transition-colors ${
                          preferences.theme === mode
                            ? 'border-[var(--primary)] bg-[var(--primary)] font-semibold text-[var(--primary-foreground)]'
                            : 'border-[var(--border)] bg-[var(--background)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
                        }`}
                      >
                        {mode}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Accent Color */}
                <div className="space-y-3 rounded-md border border-[var(--border)] bg-[var(--card)] p-3">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="font-medium text-[var(--foreground)]">Accent Color</div>
                      <div className="text-[11px] text-[var(--muted-foreground)]">
                        Drives selection, focus rings, and active highlights across the workspace.
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onUpdatePreferences({ accentColor: null })}
                      disabled={!preferences.accentColor}
                      className="shrink-0 cursor-pointer rounded-md border border-[var(--border)] px-2.5 py-1 text-[11px] text-[var(--muted-foreground)] hover:text-[var(--foreground)] disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      Reset
                    </button>
                  </div>
                  <div role="radiogroup" aria-label="Accent color" className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      role="radio"
                      aria-checked={!preferences.accentColor}
                      onClick={() => onUpdatePreferences({ accentColor: null })}
                      className={`flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] transition-colors ${
                        !preferences.accentColor
                          ? 'border-[var(--primary)] bg-[var(--primary-muted)] text-[var(--foreground)]'
                          : 'border-[var(--border)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
                      }`}
                    >
                      <span className="size-3 rounded-full border border-current" aria-hidden />
                      Theme default
                    </button>
                    {ACCENT_PRESETS.map(({ hex, name }) => {
                      const active = (preferences.accentColor ?? '').toLowerCase() === hex.toLowerCase();
                      return (
                        <button
                          key={hex}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          onClick={() => onUpdatePreferences({ accentColor: hex })}
                          className={`flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] transition-colors ${
                            active
                              ? 'border-[var(--primary)] bg-[var(--primary-muted)] font-medium text-[var(--foreground)]'
                              : 'border-[var(--border)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
                          }`}
                        >
                          <span
                            className="size-3 rounded-full"
                            style={{ backgroundColor: hex }}
                            aria-hidden
                          />
                          {name}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}

            {effectiveTab === 'graph' && (
              <div className="space-y-4">
                <div>
                  <h3 className="text-sm font-semibold text-[var(--foreground)]">Graph Defaults</h3>
                  <p className="mt-0.5 text-[var(--muted-foreground)]">
                    Persisted locally in your browser for this Forge workspace.
                  </p>
                </div>

                <div className="space-y-2 rounded-md border border-[var(--border)] bg-[var(--card)] p-3">
                  <div className="font-medium text-[var(--foreground)]">Default Display Mode</div>
                  <div className="grid grid-cols-2 gap-2">
                    {(['cards', 'cosmos'] as const).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => onUpdatePreferences({ defaultGraphMode: mode })}
                        aria-pressed={preferences.defaultGraphMode === mode}
                        className={`cursor-pointer rounded border px-3 py-1.5 font-medium capitalize transition-colors ${
                          preferences.defaultGraphMode === mode
                            ? 'border-[var(--primary)] bg-[var(--primary-muted)] text-[var(--foreground)]'
                            : 'border-[var(--border)] bg-[var(--background)] text-[var(--muted-foreground)]'
                        }`}
                      >
                        {mode}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-2 rounded-md border border-[var(--border)] bg-[var(--card)] p-3">
                  <div className="font-medium text-[var(--foreground)]">Layout Direction</div>
                  <div className="grid grid-cols-2 gap-2">
                    {(
                      [
                        { id: 'TB', label: 'Top → Bottom' },
                        { id: 'LR', label: 'Left → Right' },
                      ] as Array<{ id: LayoutDirection; label: string }>
                    ).map((dir) => (
                      <button
                        key={dir.id}
                        type="button"
                        onClick={() => onUpdatePreferences({ layoutDirection: dir.id })}
                        aria-pressed={preferences.layoutDirection === dir.id}
                        className={`cursor-pointer rounded border px-3 py-1.5 font-medium transition-colors ${
                          preferences.layoutDirection === dir.id
                            ? 'border-[var(--primary)] bg-[var(--primary-muted)] text-[var(--foreground)]'
                            : 'border-[var(--border)] bg-[var(--background)] text-[var(--muted-foreground)]'
                        }`}
                      >
                        {dir.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="rounded-md border border-[var(--border)] bg-[var(--card)] p-3">
                  <div className="mb-1.5 flex items-center justify-between">
                    <label
                      htmlFor="settings-node-spacing"
                      className="font-medium text-[var(--foreground)]"
                    >
                      Node Spacing
                    </label>
                    <span className="font-mono text-[var(--primary)]">
                      {preferences.nodeSpacing.toFixed(1)}x
                    </span>
                  </div>
                  <input
                    id="settings-node-spacing"
                    type="range"
                    min={MIN_NODE_SPACING}
                    max={MAX_NODE_SPACING}
                    step={0.1}
                    value={preferences.nodeSpacing}
                    onChange={(e) =>
                      onUpdatePreferences({ nodeSpacing: Number(e.target.value) })
                    }
                    className="w-full accent-[var(--primary)]"
                  />
                </div>

                <div className="flex items-center justify-between rounded-md border border-[var(--border)] bg-[var(--card)] p-3">
                  <div className="font-medium text-[var(--foreground)]">Show File Nodes</div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={preferences.showFileNodes}
                    onClick={() =>
                      onUpdatePreferences({ showFileNodes: !preferences.showFileNodes })
                    }
                    className={`cursor-pointer rounded-full px-2.5 py-1 font-mono text-[11px] font-semibold ${
                      preferences.showFileNodes
                        ? 'bg-[var(--primary)] text-[var(--primary-foreground)]'
                        : 'border border-[var(--border)] bg-[var(--background)] text-[var(--muted-foreground)]'
                    }`}
                  >
                    {preferences.showFileNodes ? 'ON' : 'OFF'}
                  </button>
                </div>
              </div>
            )}

            {effectiveTab === 'privileges' && (
              <div className="space-y-4">
                <div>
                  <h3 className="text-sm font-semibold text-[var(--foreground)]">
                    RBAC &amp; Privileges
                  </h3>
                  <p className="mt-0.5 text-[var(--muted-foreground)]">
                    Resolved from Knox Roster + Jira Project Permissions.
                  </p>
                </div>

                {capabilities ? (
                  <div className="space-y-2 rounded-md border border-[var(--border)] bg-[var(--card)] p-3">
                    <div className="flex items-center justify-between border-b border-[var(--border)] pb-2">
                      <span className="text-[var(--muted-foreground)]">Effective Role</span>
                      <span className="rounded-full border border-[var(--primary)]/40 bg-[var(--primary-muted)] px-2.5 py-0.5 font-mono text-[11px] font-semibold text-[var(--primary)]">
                        {capabilities.role}
                      </span>
                    </div>
                    <ul className="space-y-1.5 pt-1">
                      {capabilityRows.map((row) => (
                        <li key={row.label} className="flex items-center justify-between">
                          <span className="text-[var(--foreground)]">{row.label}</span>
                          {row.allowed ? (
                            <span className="flex items-center gap-1 font-mono text-[11px] text-[var(--success)]">
                              <CheckCircle2 className="size-3.5" aria-hidden />
                              Allowed
                            </span>
                          ) : (
                            <span className="flex items-center gap-1 font-mono text-[11px] text-[var(--muted-foreground)]">
                              <XCircle className="size-3.5" aria-hidden />
                              Read-only
                            </span>
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : (
                  <div className="rounded-md border border-[var(--border)] bg-[var(--card)] p-3 text-[var(--muted-foreground)]">
                    Capability metadata is loading from Jira permissions…
                  </div>
                )}
              </div>
            )}

            {effectiveTab === 'ingestion' && (
              <div className="space-y-4">
                <div>
                  <h3 className="text-sm font-semibold text-[var(--foreground)]">
                    Ingestion &amp; Rovo MCP
                  </h3>
                  <p className="mt-0.5 text-[var(--muted-foreground)]">
                    Inbound GitHub webhook &amp; zero-egress Forge MCP status.
                  </p>
                </div>

                <div className="rounded-md border border-[var(--border)] bg-[var(--card)] p-3">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-[var(--foreground)]">
                      Inbound Git Webhook
                    </span>
                    <span className="rounded-full border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 font-mono text-[10px] text-[var(--muted-foreground)]">
                      {webhookInfo?.configured ? 'Configured' : 'Demo / Unconfigured'}
                    </span>
                  </div>
                  <p className="mt-1.5 break-all font-mono text-[11px] text-[var(--muted-foreground)]">
                    {webhookInfo?.url ?? 'Deploy Forge webtrigger (knox-git-webhook) to obtain URL'}
                  </p>
                </div>

                <div className="rounded-md border border-[var(--border)] bg-[var(--card)] p-3">
                  <div className="font-medium text-[var(--foreground)]">
                    Runs on Atlassian · Zero-Egress
                  </div>
                  <p className="mt-1 text-[11px] text-[var(--muted-foreground)]">
                    13 `rovo:mcp` tools and Forge SQL storage run entirely within Atlassian Cloud
                    with zero outbound network egress.
                  </p>
                </div>
              </div>
            )}

            {effectiveTab === 'shortcuts' && (
              <div className="space-y-4">
                <div>
                  <h3 className="text-sm font-semibold text-[var(--foreground)]">
                    Keyboard Shortcuts
                  </h3>
                  <p className="mt-0.5 text-[var(--muted-foreground)]">
                    Fast navigation across the Knox Decision Intelligence workspace.
                  </p>
                </div>

                <div className="divide-y divide-[var(--border)] rounded-md border border-[var(--border)] bg-[var(--card)]">
                  {SHORTCUT_ITEMS.map((item) => (
                    <div
                      key={item.keys}
                      className="flex items-center justify-between px-3 py-2.5"
                    >
                      <span className="text-[var(--foreground)]">{item.description}</span>
                      <kbd className="rounded border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 font-mono text-[11px] text-[var(--primary)]">
                        {item.keys}
                      </kbd>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {effectiveTab === 'about' && (
              <div className="space-y-4">
                <div className="flex items-center gap-3">
                  <KnoxLogo size={36} variant="card" />
                  <div>
                    <h3 className="text-sm font-semibold text-[var(--foreground)]">
                      About Knox Cloud
                    </h3>
                    <p className="mt-0.5 text-[var(--muted-foreground)]">
                      Knox Decision Intelligence · Version 3.5.0 (Runs on Atlassian)
                    </p>
                  </div>
                </div>

                <div className="space-y-2.5 rounded-md border border-[var(--border)] bg-[var(--card)] p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="font-medium text-[var(--foreground)]">Seed Demo Project</div>
                      <div className="text-[11px] text-[var(--muted-foreground)]">
                        Populate Decisions, Architecture Rules, Open Questions, tickets/PR metadata, and Team & Permissions for {projectKey}.
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={seeding || clearing || !(capabilities?.canMutateDecisions ?? true)}
                        onClick={handleSeedDemo}
                        className="flex cursor-pointer items-center gap-1.5 rounded-md bg-[var(--primary)] px-3 py-1.5 font-semibold text-[var(--primary-foreground)] transition-colors hover:bg-[var(--primary-hover)] disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <Database className="size-3.5" aria-hidden />
                        {seeding ? 'Seeding…' : 'Seed Demo Project'}
                      </button>
                      <button
                        type="button"
                        disabled={clearing || seeding || !(capabilities?.canDeleteDecisions ?? false)}
                        onClick={handleClearDemo}
                        className="flex cursor-pointer items-center gap-1.5 rounded-md border border-[var(--danger)]/40 bg-[var(--background)] px-3 py-1.5 font-medium text-[var(--danger)] transition-colors hover:bg-[var(--danger)]/10 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <Trash2 className="size-3.5" aria-hidden />
                        {clearing ? 'Deleting…' : 'Delete Sample Data'}
                      </button>
                    </div>
                  </div>

                  <div className="border-t border-[var(--border)] pt-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="font-medium text-[var(--foreground)]">
                          Interactive Walkthrough
                        </div>
                        <div className="text-[11px] text-[var(--muted-foreground)]">
                          Revisit the 4-step Atlassian Cloud onboarding tour anytime.
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onReplayTour();
                        }}
                        className="flex cursor-pointer items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--background)] px-3 py-1.5 font-medium text-[var(--foreground)] transition-colors hover:border-[var(--primary)]/50"
                      >
                        <Compass className="size-3.5 text-[var(--primary)]" aria-hidden />
                        Replay Onboarding Tour
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
