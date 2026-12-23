/** Appearance theme — CSS variables via `data-theme` on `<html>`. */

export type ThemePreference = "dark" | "light" | "system";
export type ResolvedTheme = "dark" | "light";

// Backwards-compatible alias for existing code referencing ThemeMode
export type ThemeMode = ResolvedTheme;

export const THEME_STORAGE_KEY = "knox_theme";
export const SETTINGS_STORAGE_KEY = "knox_user_settings_v1";
export const DEFAULT_THEME_PREFERENCE: ThemePreference = "dark";
export const DEFAULT_THEME: ResolvedTheme = "dark";

export function isThemePreference(value: unknown): value is ThemePreference {
  return value === "light" || value === "dark" || value === "system";
}

export function isResolvedTheme(value: unknown): value is ResolvedTheme {
  return value === "light" || value === "dark";
}

/** Check OS dark mode preference. */
export function getSystemTheme(): ResolvedTheme {
  if (typeof window === "undefined" || !window.matchMedia) return "dark";
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

/** Resolve a user preference ('dark' | 'light' | 'system') to concrete 'dark' | 'light'. */
export function resolveTheme(preference: ThemePreference): ResolvedTheme {
  if (preference === "system") {
    return getSystemTheme();
  }
  return preference;
}

/**
 * Read persisted preference with safe migration.
 * Checks `knox_theme`, falls back to `knox_user_settings_v1.theme`, and normalizes.
 */
export function getStoredThemePreference(): ThemePreference {
  try {
    if (typeof window === "undefined") return DEFAULT_THEME_PREFERENCE;
    const raw = localStorage.getItem(THEME_STORAGE_KEY);
    if (isThemePreference(raw)) return raw;

    // Safe migration from knox_user_settings_v1
    const rawSettings = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (rawSettings) {
      try {
        const parsed = JSON.parse(rawSettings);
        if (parsed && isThemePreference(parsed.theme)) {
          localStorage.setItem(THEME_STORAGE_KEY, parsed.theme);
          return parsed.theme;
        }
      } catch {}
    }
    return DEFAULT_THEME_PREFERENCE;
  } catch {
    return DEFAULT_THEME_PREFERENCE;
  }
}

/** Backwards-compatible getter returning resolved theme mode ('dark' | 'light'). */
export function getStoredTheme(): ResolvedTheme {
  return resolveTheme(getStoredThemePreference());
}

/**
 * Apply resolved theme to the document and persist preference to `localStorage`.
 * Clears FOUC inline colors from `index.html` so CSS variables take over.
 */
export function applyTheme(resolved: ResolvedTheme): void {
  if (typeof document === "undefined") return;

  const root = document.documentElement;
  root.setAttribute("data-theme", resolved);
  root.style.colorScheme = resolved;
  root.classList.toggle("dark", resolved === "dark");
  root.classList.toggle("light", resolved === "light");

  root.style.removeProperty("background-color");
  root.style.removeProperty("color");
  if (document.body) {
    document.body.style.removeProperty("background-color");
    document.body.style.removeProperty("color");
  }
}

/**
 * Listen for live OS system theme changes.
 * Calls handler with new resolved theme when system theme shifts.
 */
export function initThemeListener(onSystemChange: (resolved: ResolvedTheme) => void): () => void {
  if (typeof window === "undefined" || !window.matchMedia) return () => {};
  const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
  const handler = (e: MediaQueryListEvent) => {
    onSystemChange(e.matches ? "dark" : "light");
  };
  mediaQuery.addEventListener("change", handler);
  return () => mediaQuery.removeEventListener("change", handler);
}

export function toggleTheme(current: ResolvedTheme): ResolvedTheme {
  return current === "dark" ? "light" : "dark";
}

import type { AccentTargets, ThemePaletteId } from "@/types/ui";

export interface ThemePalettePreset {
  id: ThemePaletteId;
  label: string;
  description: string;
  darkTint: string | null;
  lightTint: string | null;
  defaultAccent: string;
}

/** Curated surface theme palettes supporting both Dark and Light modes. */
export const THEME_PALETTES: readonly ThemePalettePreset[] = [
  {
    id: "graphite",
    label: "Graphite",
    description: "Neutral achromatic base",
    darkTint: null,
    lightTint: null,
    defaultAccent: "#4a8ad6",
  },
  {
    id: "midnight",
    label: "Midnight Indigo",
    description: "Deep navy-slate depth",
    darkTint: "#1e2a5a",
    lightTint: "#3b4f9e",
    defaultAccent: "#6366f1",
  },
  {
    id: "nord",
    label: "Nordic Slate",
    description: "Cool arctic blue-grey",
    darkTint: "#2e4057",
    lightTint: "#4c6b8a",
    defaultAccent: "#38bdf8",
  },
  {
    id: "forest",
    label: "Forest Vault",
    description: "Subtle emerald charcoal",
    darkTint: "#183d2e",
    lightTint: "#2a6b52",
    defaultAccent: "#44a282",
  },
  {
    id: "espresso",
    label: "Warm Espresso",
    description: "Warm amber & paper",
    darkTint: "#4a3222",
    lightTint: "#8c6244",
    defaultAccent: "#d9a441",
  },
  {
    id: "obsidian",
    label: "Obsidian Violet",
    description: "Deep plum-black glow",
    darkTint: "#382152",
    lightTint: "#6c4aa3",
    defaultAccent: "#8b7bd8",
  },
] as const;

/** Expanded accent presets offered in Settings → Appearance. */
export const ACCENT_PRESETS = [
  { hex: "#4a8ad6", label: "Signal blue" },
  { hex: "#38bdf8", label: "Sky cyan" },
  { hex: "#44a282", label: "Deep teal" },
  { hex: "#10b981", label: "Emerald" },
  { hex: "#8fbf4a", label: "Lime" },
  { hex: "#d9a441", label: "Amber" },
  { hex: "#f97316", label: "Sunset coral" },
  { hex: "#e5566f", label: "Rose" },
  { hex: "#d946ef", label: "Magenta" },
  { hex: "#8b7bd8", label: "Violet" },
  { hex: "#6366f1", label: "Indigo" },
  { hex: "#b59b5c", label: "Slate gold" },
] as const;

export function isAccentHex(value: unknown): value is string {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);
}

export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

export function hexToRgb(hex: string): RgbColor {
  const safe = isAccentHex(hex) ? hex : "#4a8ad6";
  return {
    r: parseInt(safe.slice(1, 3), 16),
    g: parseInt(safe.slice(3, 5), 16),
    b: parseInt(safe.slice(5, 7), 16),
  };
}

function clampChannel(n: number): number {
  return Math.max(0, Math.min(255, Math.round(Number.isFinite(n) ? n : 0)));
}

export function rgbToHex(r: number, g: number, b: number): string {
  const toHex = (c: number) => clampChannel(c).toString(16).padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export function formatRgb(hex: string): string {
  const { r, g, b } = hexToRgb(hex);
  return `rgb(${r}, ${g}, ${b})`;
}

function channelToLinear(channel: number): number {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function relativeLuminance(hex: string): number {
  const { r, g, b } = hexToRgb(hex);
  return (
    0.2126 * channelToLinear(r) +
    0.7152 * channelToLinear(g) +
    0.0722 * channelToLinear(b)
  );
}

/** WCAG contrast ratio (1..21) between two `#rrggbb` colors. */
export function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

/** White or near-black, whichever reads better on the chosen accent. */
export function accentForeground(hex: string): string {
  return relativeLuminance(hex) > 0.45 ? "#0b0b0c" : "#ffffff";
}

const SURFACE_TOKENS = [
  "--background",
  "--sidebar",
  "--card",
  "--popover",
  "--raised",
  "--muted",
  "--surface",
  "--border-subtle",
  "--rule",
] as const;

/**
 * Tint surface tokens using a curated palette or custom RGB hex color while
 * bounding mix strength (0..35%) so contrast remains readable in both modes.
 */
export function applyThemePalette(
  paletteId: ThemePaletteId | undefined,
  customHex: string | null | undefined,
  tintStrength: number | undefined,
  resolved: ResolvedTheme
): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;

  const palette = THEME_PALETTES.find((p) => p.id === paletteId) ?? THEME_PALETTES[0];
  const tint = isAccentHex(customHex)
    ? customHex
    : resolved === "dark"
      ? palette.darkTint
      : palette.lightTint;
  const strength = Math.max(0, Math.min(35, Math.round(tintStrength ?? 12)));

  if (!tint || strength === 0) {
    for (const token of SURFACE_TOKENS) root.style.removeProperty(token);
    return;
  }

  const base =
    resolved === "dark"
      ? {
          background: "#171719",
          sidebar: "#131217",
          card: "#1d1d21",
          popover: "#1c1c1f",
          raised: "#212023",
          muted: "#212023",
          borderSubtle: "#38383e",
        }
      : {
          background: "#f4f5f7",
          sidebar: "#ffffff",
          card: "#ffffff",
          popover: "#ffffff",
          raised: "#f0f2f5",
          muted: "#eceff2",
          borderSubtle: "#d0d4dc",
        };

  const bgMix = resolved === "dark" ? strength : Math.round(strength * 0.45);
  const cardMix = resolved === "dark" ? Math.round(strength * 0.85) : Math.round(strength * 0.25);
  const sidebarMix = resolved === "dark" ? Math.round(strength * 1.15) : Math.round(strength * 0.2);
  const borderMix = resolved === "dark" ? Math.min(45, Math.round(strength * 1.4)) : Math.min(35, Math.round(strength * 0.7));

  root.style.setProperty("--background", `color-mix(in oklab, ${base.background}, ${tint} ${bgMix}%)`);
  root.style.setProperty("--sidebar", `color-mix(in oklab, ${base.sidebar}, ${tint} ${sidebarMix}%)`);
  root.style.setProperty("--surface", `color-mix(in oklab, ${base.sidebar}, ${tint} ${sidebarMix}%)`);
  root.style.setProperty("--card", `color-mix(in oklab, ${base.card}, ${tint} ${cardMix}%)`);
  root.style.setProperty("--popover", `color-mix(in oklab, ${base.popover}, ${tint} ${cardMix}%)`);
  root.style.setProperty("--raised", `color-mix(in oklab, ${base.raised}, ${tint} ${cardMix}%)`);
  root.style.setProperty("--muted", `color-mix(in oklab, ${base.muted}, ${tint} ${bgMix}%)`);
  root.style.setProperty("--border-subtle", `color-mix(in oklab, ${base.borderSubtle}, ${tint} ${borderMix}%)`);
  root.style.setProperty("--rule", `color-mix(in oklab, ${base.borderSubtle}, ${tint} ${borderMix}%)`);
}

const ACCENT_TOKENS = [
  "--primary",
  "--primary-foreground",
  "--primary-hover",
  "--primary-muted",
  "--selection-bg",
  "--selection-fg",
  "--focus-ring",
  "--swatch-a",
  "--scrollbar-thumb-hover",
  "--plan",
  "--graph-edge-live",
  "--graph-node-ring",
] as const;

const ALL_TARGETS: AccentTargets = {
  ui: true,
  focusRings: true,
  graphs: true,
  livePaths: true,
};

/**
 * Apply (or clear) a user accent across selected visual targets on <html>.
 */
export function applyAccent(
  hex: string | null | undefined,
  targets: AccentTargets = ALL_TARGETS
): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;

  for (const token of ACCENT_TOKENS) root.style.removeProperty(token);

  if (!isAccentHex(hex)) {
    return;
  }

  const fg = accentForeground(hex);

  if (targets.ui) {
    root.style.setProperty("--primary", hex);
    root.style.setProperty("--primary-foreground", fg);
    root.style.setProperty("--primary-hover", `color-mix(in oklab, ${hex} 88%, #000)`);
    root.style.setProperty("--primary-muted", `color-mix(in srgb, ${hex} 18%, transparent)`);
    root.style.setProperty("--selection-bg", `color-mix(in srgb, ${hex} 34%, transparent)`);
    root.style.setProperty("--selection-fg", "var(--foreground)");
  }

  if (targets.focusRings) {
    root.style.setProperty("--focus-ring", `color-mix(in srgb, ${hex} 78%, transparent)`);
  }

  if (targets.graphs) {
    root.style.setProperty("--swatch-a", hex);
    root.style.setProperty("--scrollbar-thumb-hover", `color-mix(in srgb, ${hex} 52%, transparent)`);
  }

  if (targets.livePaths) {
    root.style.setProperty("--plan", hex);
    root.style.setProperty("--graph-edge-live", hex);
    root.style.setProperty("--graph-node-ring", `color-mix(in srgb, ${hex} 60%, transparent)`);
  }
}

/** Apply root UI font scale ('compact' | 'default' | 'large'). */
export function applyUiScale(scale: "compact" | "default" | "large" | undefined): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const map = {
    compact: "14px",
    default: "15px",
    large: "16.5px",
  } as const;
  root.style.fontSize = map[scale ?? "default"];
}

/** Apply corner radius personality ('sharp' | 'balanced' | 'rounded'). */
export function applyCornerRadius(
  preset: "sharp" | "balanced" | "rounded" | undefined
): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const map = {
    sharp: { card: "4px", control: "3px" },
    balanced: { card: "10px", control: "6px" },
    rounded: { card: "14px", control: "10px" },
  } as const;
  const chosen = map[preset ?? "balanced"];
  root.style.setProperty("--radius-card", chosen.card);
  root.style.setProperty("--radius-control", chosen.control);
}

/** Toggle forced reduced-motion override on `<html>`. */
export function applyReducedMotion(pref: "system" | "on" | undefined): void {
  if (typeof document === "undefined") return;
  document.documentElement.classList.toggle("knox-reduced-motion", pref === "on");
}
