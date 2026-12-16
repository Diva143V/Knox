import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CLIENT_PREFERENCES,
  ONBOARDING_STORAGE_KEY,
  PREFERENCES_STORAGE_KEY,
  hasCompletedOnboarding,
  loadPreferences,
  savePreferences,
  setOnboardingCompleted,
  updatePreferences,
  type StorageLike,
} from '../lib/preferences';

function createMemoryStorage(): StorageLike {
  const store = new Map<string, string>();
  return {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value);
    },
    removeItem: (key) => {
      store.delete(key);
    },
  };
}

describe('ClientPreferences (T-B11)', () => {
  it('returns defaults safely when storage is unavailable (SSR/Vitest node env)', () => {
    const prefs = loadPreferences(null);
    expect(prefs).toEqual(DEFAULT_CLIENT_PREFERENCES);
    expect(prefs.defaultGraphMode).toBe('cards');
    expect(prefs.showFileNodes).toBe(true);
    expect(prefs.compactDensity).toBe(false);
    expect(prefs.layoutDirection).toBe('TB');
    expect(prefs.nodeSpacing).toBe(1);
    expect(prefs.onboardingCompleted).toBe(false);
    expect(() => savePreferences(prefs, null)).not.toThrow();
    expect(hasCompletedOnboarding(null)).toBe(false);
    expect(() => setOnboardingCompleted(true, null)).not.toThrow();
  });

  it('persists, merges partial updates, and sanitizes invalid values', () => {
    const storage = createMemoryStorage();

    const updated = updatePreferences(
      {
        defaultGraphMode: 'cosmos',
        layoutDirection: 'LR',
        nodeSpacing: 1.5,
        compactDensity: true,
        showFileNodes: false,
      },
      storage,
    );

    expect(updated).toEqual({
      defaultGraphMode: 'cosmos',
      layoutDirection: 'LR',
      nodeSpacing: 1.5,
      compactDensity: true,
      showFileNodes: false,
      onboardingCompleted: false,
      theme: 'light',
      accentColor: '#4a8ad6',
    });

    const reloaded = loadPreferences(storage);
    expect(reloaded).toEqual(updated);

    // Corrupted JSON falls back cleanly to defaults
    storage.setItem(PREFERENCES_STORAGE_KEY, '{not-valid-json');
    expect(loadPreferences(storage)).toEqual(DEFAULT_CLIENT_PREFERENCES);

    // Out-of-range or invalid fields are sanitized
    storage.setItem(
      PREFERENCES_STORAGE_KEY,
      JSON.stringify({
        defaultGraphMode: 'invalid-mode',
        layoutDirection: 'DIAGONAL',
        nodeSpacing: 99,
      }),
    );
    const sanitized = loadPreferences(storage);
    expect(sanitized.defaultGraphMode).toBe('cards');
    expect(sanitized.layoutDirection).toBe('TB');
    expect(sanitized.nodeSpacing).toBe(2);
  });

  it('tracks onboarding completion via knox:onboarding:v1 storage key', () => {
    const storage = createMemoryStorage();
    expect(hasCompletedOnboarding(storage)).toBe(false);

    setOnboardingCompleted(true, storage);
    expect(storage.getItem(ONBOARDING_STORAGE_KEY)).toBe('1');
    expect(hasCompletedOnboarding(storage)).toBe(true);
    expect(loadPreferences(storage).onboardingCompleted).toBe(true);

    setOnboardingCompleted(false, storage);
    expect(storage.getItem(ONBOARDING_STORAGE_KEY)).toBeNull();
    expect(hasCompletedOnboarding(storage)).toBe(false);
  });
});
