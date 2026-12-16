import type { GraphDisplayMode } from './graphLayout';

export type LayoutDirection = 'LR' | 'TB';
export type ThemePreference = 'dark' | 'light' | 'system';

export const ACCENT_PRESETS = [
  { hex: '#4a8ad6', name: 'Signal blue' },
  { hex: '#44a282', name: 'Deep teal' },
  { hex: '#d9a441', name: 'Amber' },
  { hex: '#e5566f', name: 'Rose' },
  { hex: '#8b7bd8', name: 'Violet' },
  { hex: '#8fbf4a', name: 'Lime' },
  { hex: '#FF073A', name: 'Knox crimson' },
] as const;

export interface ClientPreferences {
  defaultGraphMode: GraphDisplayMode;
  showFileNodes: boolean;
  compactDensity: boolean;
  layoutDirection: LayoutDirection;
  nodeSpacing: number;
  onboardingCompleted: boolean;
  theme: ThemePreference;
  accentColor: string | null;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const PREFERENCES_STORAGE_KEY = 'knox:preferences:v1';
export const ONBOARDING_STORAGE_KEY = 'knox:onboarding:v1';
export const MIN_NODE_SPACING = 0.5;
export const MAX_NODE_SPACING = 2;

export const DEFAULT_CLIENT_PREFERENCES: ClientPreferences = {
  defaultGraphMode: 'cards',
  showFileNodes: true,
  compactDensity: false,
  layoutDirection: 'TB',
  nodeSpacing: 1,
  onboardingCompleted: false,
  theme: 'light',
  accentColor: '#4a8ad6',
};

function resolveStorage(explicit?: StorageLike | null): StorageLike | null {
  if (explicit !== undefined) return explicit;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

function clampNodeSpacing(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_CLIENT_PREFERENCES.nodeSpacing;
  }
  return Math.min(MAX_NODE_SPACING, Math.max(MIN_NODE_SPACING, Math.round(value * 100) / 100));
}

function sanitizePreferences(raw: Record<string, unknown>, onboardingFlag: boolean): ClientPreferences {
  const defaultGraphMode: GraphDisplayMode =
    raw.defaultGraphMode === 'cosmos' || raw.defaultGraphMode === 'cards'
      ? raw.defaultGraphMode
      : DEFAULT_CLIENT_PREFERENCES.defaultGraphMode;

  const layoutDirection: LayoutDirection =
    raw.layoutDirection === 'LR' || raw.layoutDirection === 'TB'
      ? raw.layoutDirection
      : DEFAULT_CLIENT_PREFERENCES.layoutDirection;

  const theme: ThemePreference =
    raw.theme === 'dark' || raw.theme === 'light' || raw.theme === 'system'
      ? raw.theme
      : DEFAULT_CLIENT_PREFERENCES.theme;

  const accentColor =
    typeof raw.accentColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(raw.accentColor.trim())
      ? raw.accentColor.trim()
      : DEFAULT_CLIENT_PREFERENCES.accentColor;

  return {
    defaultGraphMode,
    showFileNodes:
      typeof raw.showFileNodes === 'boolean'
        ? raw.showFileNodes
        : DEFAULT_CLIENT_PREFERENCES.showFileNodes,
    compactDensity:
      typeof raw.compactDensity === 'boolean'
        ? raw.compactDensity
        : DEFAULT_CLIENT_PREFERENCES.compactDensity,
    layoutDirection,
    nodeSpacing: clampNodeSpacing(raw.nodeSpacing),
    onboardingCompleted:
      onboardingFlag ||
      (typeof raw.onboardingCompleted === 'boolean'
        ? raw.onboardingCompleted
        : DEFAULT_CLIENT_PREFERENCES.onboardingCompleted),
    theme,
    accentColor,
  };
}

export function hasCompletedOnboarding(explicitStorage?: StorageLike | null): boolean {
  const storage = resolveStorage(explicitStorage);
  if (!storage) return false;
  try {
    const val = storage.getItem(ONBOARDING_STORAGE_KEY);
    return val === '1' || val === 'true';
  } catch {
    return false;
  }
}

export function setOnboardingCompleted(
  completed: boolean,
  explicitStorage?: StorageLike | null,
): void {
  const storage = resolveStorage(explicitStorage);
  if (!storage) return;
  try {
    if (completed) {
      storage.setItem(ONBOARDING_STORAGE_KEY, '1');
    } else {
      storage.removeItem(ONBOARDING_STORAGE_KEY);
    }
  } catch {
    // Ignore storage write errors in restricted Forge iframes.
  }
  const current = loadPreferences(storage);
  savePreferences({ ...current, onboardingCompleted: completed }, storage);
}

export function loadPreferences(explicitStorage?: StorageLike | null): ClientPreferences {
  const storage = resolveStorage(explicitStorage);
  const onboardingFlag = hasCompletedOnboarding(storage);
  if (!storage) {
    return { ...DEFAULT_CLIENT_PREFERENCES, onboardingCompleted: onboardingFlag };
  }
  try {
    const raw = storage.getItem(PREFERENCES_STORAGE_KEY);
    if (!raw) {
      return { ...DEFAULT_CLIENT_PREFERENCES, onboardingCompleted: onboardingFlag };
    }
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ...DEFAULT_CLIENT_PREFERENCES, onboardingCompleted: onboardingFlag };
    }
    return sanitizePreferences(parsed as Record<string, unknown>, onboardingFlag);
  } catch {
    return { ...DEFAULT_CLIENT_PREFERENCES, onboardingCompleted: onboardingFlag };
  }
}

export function savePreferences(
  prefs: ClientPreferences,
  explicitStorage?: StorageLike | null,
): void {
  const storage = resolveStorage(explicitStorage);
  if (!storage) return;
  try {
    storage.setItem(PREFERENCES_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore quota or sandboxed storage errors.
  }
}

export function updatePreferences(
  patch: Partial<ClientPreferences>,
  explicitStorage?: StorageLike | null,
): ClientPreferences {
  const current = loadPreferences(explicitStorage);
  const next = sanitizePreferences({ ...current, ...patch }, Boolean(patch.onboardingCompleted));
  if (typeof patch.onboardingCompleted === 'boolean') {
    const storage = resolveStorage(explicitStorage);
    if (storage) {
      try {
        if (patch.onboardingCompleted) {
          storage.setItem(ONBOARDING_STORAGE_KEY, '1');
        } else {
          storage.removeItem(ONBOARDING_STORAGE_KEY);
        }
      } catch {
        // Ignore storage write errors.
      }
    }
    next.onboardingCompleted = patch.onboardingCompleted;
  }
  savePreferences(next, explicitStorage);
  return next;
}

export function applyThemePreferences(prefs: Pick<ClientPreferences, 'theme' | 'accentColor'>): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const prefersLight =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-color-scheme: light)').matches;
  const resolved = prefs.theme === 'system' ? (prefersLight ? 'light' : 'dark') : prefs.theme;
  root.setAttribute('data-theme', resolved);

  if (prefs.accentColor) {
    const hex = prefs.accentColor;
    root.style.setProperty('--primary', hex);
    root.style.setProperty('--primary-hover', hex);
    root.style.setProperty('--focus-ring', `${hex}d9`);
    root.style.setProperty('--primary-muted', `${hex}29`);
  } else {
    root.style.removeProperty('--primary');
    root.style.removeProperty('--primary-hover');
    root.style.removeProperty('--focus-ring');
    root.style.removeProperty('--primary-muted');
  }
}
