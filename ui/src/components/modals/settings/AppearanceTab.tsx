import React, { useState, useEffect } from "react";
import { Check, ChevronDown, RotateCcw, Sparkles, SlidersHorizontal } from "lucide-react";
import { useKnoxStore } from "@/store/useKnoxStore";
import { cn } from "@/lib/cn";
import {
  ACCENT_PRESETS,
  THEME_PALETTES,
  accentForeground,
  contrastRatio,
  formatRgb,
  hexToRgb,
  isAccentHex,
  rgbToHex,
} from "@/lib/theme";
import {
  DEFAULT_ACCENT_TARGETS,
  type AccentTargets,
  type ViewTab,
} from "@/types/ui";

interface RgbSlidersProps {
  hex: string;
  onChange: (nextHex: string) => void;
  idPrefix: string;
}

const RgbSliders: React.FC<RgbSlidersProps> = ({ hex, onChange, idPrefix }) => {
  const rgb = hexToRgb(hex);
  const [hexDraft, setHexDraft] = useState(hex);

  useEffect(() => {
    setHexDraft(hex);
  }, [hex]);

  const channels: Array<{
    key: "r" | "g" | "b";
    label: string;
    value: number;
    accent: string;
  }> = [
    { key: "r", label: "R", value: rgb.r, accent: "#ef4444" },
    { key: "g", label: "G", value: rgb.g, accent: "#22c55e" },
    { key: "b", label: "B", value: rgb.b, accent: "#3b82f6" },
  ];

  const handleChannel = (key: "r" | "g" | "b", value: number) => {
    const next = { ...rgb, [key]: value };
    onChange(rgbToHex(next.r, next.g, next.b));
  };

  const handleHexInput = (raw: string) => {
    setHexDraft(raw);
    const normalized = raw.trim().startsWith("#") ? raw.trim() : `#${raw.trim()}`;
    if (isAccentHex(normalized)) {
      onChange(normalized.toLowerCase());
    }
  };

  return (
    <div className="space-y-3 pt-2">
      <div className="flex flex-wrap items-center gap-2">
        <span
          className="size-6 rounded-[var(--radius-control)] border border-border shrink-0"
          style={{ backgroundColor: hex }}
          aria-hidden
        />
        <input
          type="text"
          value={hexDraft}
          onChange={(e) => handleHexInput(e.target.value)}
          placeholder="#4a8ad6"
          aria-label={`${idPrefix} hex color`}
          className="h-7 w-24 rounded-[var(--radius-control)] border border-border bg-background px-2 font-mono text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-focus-ring"
        />
        <span className="font-mono text-xs text-muted-foreground">
          {formatRgb(hex)}
        </span>
        <label
          className="ml-auto flex items-center gap-1.5 rounded-[var(--radius-control)] border border-border bg-muted/60 px-2 py-1 text-xs text-muted-foreground hover:text-foreground cursor-pointer transition-colors"
          title="Open system color picker"
        >
          <input
            type="color"
            value={hex}
            onChange={(e) => onChange(e.target.value.toLowerCase())}
            className="size-3.5 cursor-pointer border-0 bg-transparent p-0"
            aria-label={`${idPrefix} native color picker`}
          />
          <span>Picker</span>
        </label>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        {channels.map((ch) => (
          <div key={ch.key} className="space-y-1">
            <div className="flex items-center justify-between text-xs font-mono">
              <label
                htmlFor={`${idPrefix}-${ch.key}`}
                className="font-semibold"
                style={{ color: ch.accent }}
              >
                {ch.label}
              </label>
              <span className="text-muted-foreground">{ch.value}</span>
            </div>
            <input
              id={`${idPrefix}-${ch.key}`}
              type="range"
              min={0}
              max={255}
              value={ch.value}
              onChange={(e) => handleChannel(ch.key, Number(e.target.value))}
              className="w-full cursor-pointer"
              style={{ accentColor: ch.accent }}
            />
          </div>
        ))}
      </div>
    </div>
  );
};

const ToggleSwitch: React.FC<{
  id: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
}> = ({ id, checked, onChange, label }) => (
  <button
    id={id}
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    onClick={() => onChange(!checked)}
    className={cn(
      "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors cursor-pointer",
      "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
      checked
        ? "bg-primary border-primary"
        : "bg-muted border-border"
    )}
  >
    <span
      className={cn(
        "pointer-events-none block size-3.5 rounded-full bg-white shadow-sm transition-transform",
        checked ? "translate-x-[18px]" : "translate-x-[2px]"
      )}
    />
  </button>
);

const ModeThumbnail: React.FC<{ mode: "dark" | "light" | "system" }> = ({ mode }) => {
  if (mode === "system") {
    return (
      <div className="relative h-12 w-full overflow-hidden rounded-[var(--radius-control)] border border-border/80 flex">
        <div className="w-1/2 bg-[#171719] p-1.5 flex gap-1">
          <div className="w-2 rounded-sm bg-[#25252b]" />
          <div className="flex-1 space-y-1">
            <div className="h-2 w-4/5 rounded-sm bg-[#3a3a44]" />
            <div className="h-4 rounded-sm bg-[#1d1d21] border border-[#38383e]" />
          </div>
        </div>
        <div className="w-1/2 bg-[#f4f5f7] p-1.5 flex gap-1">
          <div className="flex-1 space-y-1">
            <div className="h-2 w-4/5 rounded-sm bg-[#cfd5df]" />
            <div className="h-4 rounded-sm bg-white border border-[#d0d4dc]" />
          </div>
        </div>
      </div>
    );
  }
  const isDark = mode === "dark";
  return (
    <div
      className="h-12 w-full overflow-hidden rounded-[var(--radius-control)] border border-border/80 p-1.5 flex gap-1.5"
      style={{ backgroundColor: isDark ? "#171719" : "#f4f5f7" }}
    >
      <div
        className="w-3 rounded-sm flex flex-col gap-1 p-0.5"
        style={{ backgroundColor: isDark ? "#131217" : "#ffffff" }}
      >
        <div className="h-1.5 rounded-sm bg-primary" />
        <div
          className="h-1.5 rounded-sm"
          style={{ backgroundColor: isDark ? "#38383e" : "#d0d4dc" }}
        />
      </div>
      <div className="flex-1 space-y-1">
        <div
          className="h-2 w-2/3 rounded-sm"
          style={{ backgroundColor: isDark ? "#3a3a44" : "#cfd5df" }}
        />
        <div
          className="h-5 rounded-sm border p-1 flex items-center gap-1"
          style={{
            backgroundColor: isDark ? "#1d1d21" : "#ffffff",
            borderColor: isDark ? "#38383e" : "#d0d4dc",
          }}
        >
          <div className="h-1.5 w-6 rounded-sm bg-primary" />
          <div
            className="h-1.5 flex-1 rounded-sm"
            style={{ backgroundColor: isDark ? "#38383e" : "#e5e7eb" }}
          />
        </div>
      </div>
    </div>
  );
};

export const AppearanceTab: React.FC = () => {
  const { userSettings, updateUserSettings, resolvedTheme } = useKnoxStore();
  const [showThemeRgb, setShowThemeRgb] = useState(false);
  const [showAccentRgb, setShowAccentRgb] = useState(false);
  const [pairAccent, setPairAccent] = useState(true);

  const paletteId = userSettings.themePalette ?? "graphite";
  const customThemeColor = userSettings.customThemeColor ?? null;
  const themeTintStrength = userSettings.themeTintStrength ?? 12;
  const accentColor = userSettings.accentColor ?? null;
  const targets: AccentTargets =
    userSettings.accentTargets ?? DEFAULT_ACCENT_TARGETS;
  const uiScale = userSettings.uiScale ?? "default";
  const cornerRadius = userSettings.cornerRadius ?? "balanced";
  const reducedMotion = userSettings.reducedMotion ?? "system";

  const activePalette =
    THEME_PALETTES.find((p) => p.id === paletteId) ?? THEME_PALETTES[0];
  const activeThemeHex =
    customThemeColor ??
    activePalette[resolvedTheme === "dark" ? "darkTint" : "lightTint"] ??
    "#4a8ad6";
  const activeAccentHex = accentColor ?? "#4a8ad6";
  const fgHex = accentForeground(activeAccentHex);
  const ratio = contrastRatio(fgHex, activeAccentHex);
  const wcagLabel = ratio >= 7 ? "AAA" : ratio >= 4.5 ? "AA" : "Low";

  const allTargetsOn =
    targets.ui && targets.focusRings && targets.graphs && targets.livePaths;
  const isCustomised =
    paletteId !== "graphite" ||
    Boolean(customThemeColor) ||
    themeTintStrength !== 12 ||
    Boolean(accentColor) ||
    !allTargetsOn ||
    uiScale !== "default" ||
    cornerRadius !== "balanced" ||
    reducedMotion !== "system" ||
    userSettings.uiDensity !== "comfortable";

  const toggleTarget = (key: keyof AccentTargets) => {
    updateUserSettings({
      accentTargets: {
        ...targets,
        [key]: !targets[key],
      },
    });
  };

  const resetAll = () => {
    updateUserSettings({
      themePalette: "graphite",
      customThemeColor: null,
      themeTintStrength: 12,
      accentColor: null,
      accentTargets: { ...DEFAULT_ACCENT_TARGETS },
      uiScale: "default",
      cornerRadius: "balanced",
      reducedMotion: "system",
      uiDensity: "comfortable",
      enableGlowFx: true,
    });
  };

  return (
    <div className="space-y-5 animate-in fade-in-50 duration-150">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-foreground">Appearance</h3>
          <p className="text-xs text-muted-foreground">
            Tailor Knox&apos;s surfaces, accent energy, readability, and motion
          </p>
        </div>
        {isCustomised && (
          <button
            type="button"
            onClick={resetAll}
            className="inline-flex items-center gap-1.5 rounded-[var(--radius-control)] border border-border px-2.5 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground transition-colors cursor-pointer"
          >
            <RotateCcw className="size-3" />
            Reset all
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_272px] gap-6 items-start">
        {/* Left column — calm, progressive controls */}
        <div className="space-y-6 min-w-0">
          {/* 1. Appearance Mode — visual cards */}
          <section className="space-y-2.5">
            <span className="text-xs font-medium text-foreground block">
              Mode
            </span>
            <div className="grid grid-cols-3 gap-2.5">
              {(["dark", "light", "system"] as const).map((mode) => {
                const active = userSettings.theme === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => updateUserSettings({ theme: mode })}
                    className={cn(
                      "group rounded-[var(--radius-card)] border p-2 text-left transition-all cursor-pointer",
                      "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
                      active
                        ? "border-primary bg-primary-muted/60 shadow-xs"
                        : "border-border/80 bg-card/40 hover:border-border hover:bg-card/80"
                    )}
                  >
                    <ModeThumbnail mode={mode} />
                    <div className="mt-2 flex items-center justify-between px-0.5">
                      <span className="text-xs font-medium capitalize text-foreground">
                        {mode}
                      </span>
                      {active && <Check className="size-3.5 text-primary" />}
                    </div>
                  </button>
                );
              })}
            </div>
          </section>

          {/* 2. Color Theme Palettes + collapsible Custom RGB Mixer */}
          <section className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-foreground">
                Color Theme
              </span>
              <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={pairAccent}
                  onChange={(e) => setPairAccent(e.target.checked)}
                  className="size-3 rounded border-border accent-primary cursor-pointer"
                />
                <span>Pair accent</span>
              </label>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {THEME_PALETTES.map((p) => {
                const selected = !customThemeColor && paletteId === p.id;
                const bgChip =
                  resolvedTheme === "dark"
                    ? p.darkTint ?? "#1d1d21"
                    : p.lightTint ?? "#e5e7eb";
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() =>
                      updateUserSettings({
                        themePalette: p.id,
                        customThemeColor: null,
                        ...(pairAccent ? { accentColor: p.id === "graphite" ? null : p.defaultAccent } : {}),
                      })
                    }
                    className={cn(
                      "flex items-center gap-2.5 rounded-[var(--radius-card)] border px-2.5 py-2 text-left transition-all cursor-pointer",
                      "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
                      selected
                        ? "border-primary bg-primary-muted/60"
                        : "border-border/80 bg-card/40 hover:border-border hover:bg-card/80"
                    )}
                  >
                    <span className="relative flex -space-x-1.5 shrink-0" aria-hidden>
                      <span
                        className="size-4 rounded-full border border-border"
                        style={{ backgroundColor: bgChip }}
                      />
                      <span
                        className="size-4 rounded-full border border-card"
                        style={{ backgroundColor: p.defaultAccent }}
                      />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-xs font-medium text-foreground truncate">
                        {p.label}
                      </span>
                      <span className="block text-2xs text-muted-foreground truncate">
                        {p.description}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => setShowThemeRgb((v) => !v)}
              className="flex w-full items-center justify-between rounded-[var(--radius-control)] border border-border/70 bg-card/30 px-3 py-2 text-xs text-muted-foreground hover:text-foreground hover:bg-card/60 transition-colors cursor-pointer"
            >
              <span className="inline-flex items-center gap-2">
                <SlidersHorizontal className="size-3.5" />
                <span>Custom RGB surface tint</span>
                {customThemeColor && (
                  <span
                    className="size-2 rounded-full"
                    style={{ backgroundColor: customThemeColor }}
                  />
                )}
              </span>
              <span className="inline-flex items-center gap-2 font-mono text-2xs">
                <span>{themeTintStrength}%</span>
                <ChevronDown
                  className={cn(
                    "size-3.5 transition-transform",
                    showThemeRgb && "rotate-180"
                  )}
                />
              </span>
            </button>

            {showThemeRgb && (
              <div className="rounded-[var(--radius-card)] border border-border/80 bg-card/50 p-3 space-y-3">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <label
                      htmlFor="theme-tint-strength"
                      className="text-muted-foreground"
                    >
                      Surface Tint Intensity
                    </label>
                    <span className="font-mono text-foreground">
                      {themeTintStrength}%
                    </span>
                  </div>
                  <input
                    id="theme-tint-strength"
                    type="range"
                    min={0}
                    max={35}
                    value={themeTintStrength}
                    onChange={(e) =>
                      updateUserSettings({
                        themeTintStrength: Number(e.target.value),
                      })
                    }
                    className="w-full cursor-pointer accent-primary"
                  />
                </div>
                <RgbSliders
                  idPrefix="theme-rgb"
                  hex={activeThemeHex}
                  onChange={(nextHex) =>
                    updateUserSettings({ customThemeColor: nextHex })
                  }
                />
              </div>
            )}
          </section>

          {/* 3. Accent Color — clean swatch row + collapsible RGB & Targets */}
          <section className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-foreground">
                Accent Color
              </span>
              <span
                className={cn(
                  "rounded-md border px-1.5 py-0.5 font-mono text-2xs",
                  ratio >= 4.5
                    ? "border-success/40 bg-success/10 text-success"
                    : "border-warning/40 bg-warning/10 text-warning"
                )}
              >
                {accentColor ?? "Default"} · {ratio.toFixed(1)}:1 {wcagLabel}
              </span>
            </div>

            <div
              role="radiogroup"
              aria-label="Accent color"
              className="flex flex-wrap items-center gap-2 rounded-[var(--radius-card)] border border-border/80 bg-card/40 p-2.5"
            >
              <button
                type="button"
                role="radio"
                aria-checked={!accentColor}
                onClick={() => updateUserSettings({ accentColor: null })}
                title="Follow theme default accent"
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors cursor-pointer",
                  !accentColor
                    ? "border-primary bg-primary-muted text-foreground font-medium"
                    : "border-border text-muted-foreground hover:text-foreground"
                )}
              >
                <Sparkles className="size-3" />
                Auto
              </button>

              {ACCENT_PRESETS.map(({ hex, label }) => {
                const active = (accentColor ?? "").toLowerCase() === hex;
                const checkColor = accentForeground(hex);
                return (
                  <button
                    key={hex}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    aria-label={label}
                    title={label}
                    onClick={() => updateUserSettings({ accentColor: hex })}
                    className={cn(
                      "flex size-6 items-center justify-center rounded-full border transition-transform duration-100 cursor-pointer",
                      "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
                      active
                        ? "scale-110 border-foreground shadow-xs"
                        : "border-black/15 hover:scale-105"
                    )}
                    style={{ backgroundColor: hex, color: checkColor }}
                  >
                    {active && <Check className="size-3 stroke-[3]" />}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => setShowAccentRgb((v) => !v)}
              className="flex w-full items-center justify-between rounded-[var(--radius-control)] border border-border/70 bg-card/30 px-3 py-2 text-xs text-muted-foreground hover:text-foreground hover:bg-card/60 transition-colors cursor-pointer"
            >
              <span className="inline-flex items-center gap-2">
                <SlidersHorizontal className="size-3.5" />
                <span>Custom RGB mixer &amp; drive targets</span>
              </span>
              <span className="inline-flex items-center gap-2 font-mono text-2xs">
                <span>
                  {[targets.ui, targets.focusRings, targets.graphs, targets.livePaths].filter(Boolean).length}/4 active
                </span>
                <ChevronDown
                  className={cn(
                    "size-3.5 transition-transform",
                    showAccentRgb && "rotate-180"
                  )}
                />
              </span>
            </button>

            {showAccentRgb && (
              <div className="rounded-[var(--radius-card)] border border-border/80 bg-card/50 p-3 space-y-3">
                <RgbSliders
                  idPrefix="accent-rgb"
                  hex={activeAccentHex}
                  onChange={(nextHex) =>
                    updateUserSettings({ accentColor: nextHex })
                  }
                />
                <div className="space-y-2 pt-2 border-t border-border/60">
                  <span className="text-xs text-muted-foreground block">
                    Apply accent color to:
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {(
                      [
                        ["ui", "UI & Selections"],
                        ["focusRings", "Focus Rings"],
                        ["graphs", "Graphs & Charts"],
                        ["livePaths", "Live Paths"],
                      ] as const
                    ).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => toggleTarget(key)}
                        className={cn(
                          "rounded-[var(--radius-control)] border px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer",
                          targets[key]
                            ? "border-primary bg-primary-muted text-foreground"
                            : "border-border bg-background/40 text-muted-foreground hover:text-foreground"
                        )}
                      >
                        {targets[key] ? "✓ " : ""}
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </section>

          {/* 4. Layout, Readability & Motion — grouped list */}
          <section className="space-y-2">
            <span className="text-xs font-medium text-foreground block">
              Layout &amp; Accessibility
            </span>
            <div className="divide-y divide-border/60 rounded-[var(--radius-card)] border border-border/80 bg-card/40">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-3.5 py-3">
                <div>
                  <span className="text-xs font-medium text-foreground block">
                    Interface Density
                  </span>
                  <span className="text-2xs text-muted-foreground">
                    Spacing inside tables, rows, and cards
                  </span>
                </div>
                <div className="inline-flex rounded-[var(--radius-control)] border border-border bg-background/60 p-0.5 shrink-0">
                  {(["comfortable", "compact"] as const).map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => updateUserSettings({ uiDensity: d })}
                      className={cn(
                        "rounded-[calc(var(--radius-control)-2px)] px-2.5 py-1 text-xs capitalize transition-colors cursor-pointer",
                        userSettings.uiDensity === d
                          ? "bg-primary text-primary-foreground font-medium"
                          : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      {d}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-3.5 py-3">
                <div>
                  <span className="text-xs font-medium text-foreground block">
                    UI Scale
                  </span>
                  <span className="text-2xs text-muted-foreground">
                    Global text size across every view
                  </span>
                </div>
                <div className="inline-flex rounded-[var(--radius-control)] border border-border bg-background/60 p-0.5 shrink-0">
                  {(
                    [
                      ["compact", "90%"],
                      ["default", "100%"],
                      ["large", "110%"],
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => updateUserSettings({ uiScale: val })}
                      className={cn(
                        "rounded-[calc(var(--radius-control)-2px)] px-2.5 py-1 text-xs font-mono transition-colors cursor-pointer",
                        uiScale === val
                          ? "bg-primary text-primary-foreground font-medium"
                          : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-3.5 py-3">
                <div>
                  <span className="text-xs font-medium text-foreground block">
                    Corner Radius
                  </span>
                  <span className="text-2xs text-muted-foreground">
                    Sharp terminal edges or softer rounded cards
                  </span>
                </div>
                <div className="inline-flex rounded-[var(--radius-control)] border border-border bg-background/60 p-0.5 shrink-0">
                  {(["sharp", "balanced", "rounded"] as const).map((r) => (
                    <button
                      key={r}
                      type="button"
                      onClick={() => updateUserSettings({ cornerRadius: r })}
                      className={cn(
                        "rounded-[calc(var(--radius-control)-2px)] px-2.5 py-1 text-xs capitalize transition-colors cursor-pointer",
                        cornerRadius === r
                          ? "bg-primary text-primary-foreground font-medium"
                          : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      {r}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-between gap-3 px-3.5 py-3">
                <div>
                  <label
                    htmlFor="setting-glow-fx"
                    className="text-xs font-medium text-foreground block cursor-pointer"
                  >
                    Graph Motion &amp; Glow FX
                  </label>
                  <span className="text-2xs text-muted-foreground">
                    Ambient card drift and orbiting node rims
                  </span>
                </div>
                <ToggleSwitch
                  id="setting-glow-fx"
                  label="Graph Motion and Glow FX"
                  checked={userSettings.enableGlowFx}
                  onChange={(checked) =>
                    updateUserSettings({ enableGlowFx: checked })
                  }
                />
              </div>

              <div className="flex items-center justify-between gap-3 px-3.5 py-3">
                <div>
                  <label
                    htmlFor="setting-reduced-motion"
                    className="text-xs font-medium text-foreground block cursor-pointer"
                  >
                    Reduce Motion
                  </label>
                  <span className="text-2xs text-muted-foreground">
                    Disable transitions and pulsing animations
                  </span>
                </div>
                <ToggleSwitch
                  id="setting-reduced-motion"
                  label="Reduce Motion"
                  checked={reducedMotion === "on"}
                  onChange={(checked) =>
                    updateUserSettings({
                      reducedMotion: checked ? "on" : "system",
                    })
                  }
                />
              </div>

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-3.5 py-3">
                <div>
                  <label
                    htmlFor="setting-startup-view"
                    className="text-xs font-medium text-foreground block"
                  >
                    Default Startup View
                  </label>
                  <span className="text-2xs text-muted-foreground">
                    Screen opened automatically on launch
                  </span>
                </div>
                <select
                  id="setting-startup-view"
                  value={userSettings.defaultStartupView}
                  onChange={(e) =>
                    updateUserSettings({
                      defaultStartupView: e.target.value as ViewTab,
                    })
                  }
                  className="h-8 px-2.5 rounded-[var(--radius-control)] border border-border bg-background text-xs font-mono text-foreground focus:outline-none focus:ring-2 focus:ring-focus-ring cursor-pointer"
                >
                  <option value="dashboard">Dashboard</option>
                  <option value="graph">Knowledge Graph</option>
                  <option value="query">Query Console</option>
                  <option value="agent">Agent Copilot</option>
                  <option value="stats">Metrics &amp; Statistics</option>
                  <option value="ingest">Ingest Transcripts</option>
                  <option value="scanner">Human Edit Scan</option>
                  <option value="mcp">MCP Configuration</option>
                  <option value="workspace">Workspace</option>
                </select>
              </div>
            </div>
          </section>
        </div>

        {/* Right column — sticky miniature Knox shell preview */}
        <aside className="lg:sticky lg:top-0 space-y-3">
          <div className="overflow-hidden rounded-[var(--radius-card)] border border-border bg-background shadow-sm">
            {/* Mini top bar */}
            <div className="flex items-center justify-between border-b border-border-subtle bg-sidebar px-3 py-2">
              <div className="flex items-center gap-1.5">
                <span className="size-2 rounded-full bg-primary" />
                <span className="text-2xs font-semibold text-foreground">
                  Knox Preview
                </span>
              </div>
              <span className="rounded bg-primary-muted px-1.5 py-0.5 font-mono text-3xs text-foreground">
                {resolvedTheme}
              </span>
            </div>

            {/* Mini shell body */}
            <div className="flex min-h-[210px]">
              {/* Mini rail */}
              <div className="w-10 border-r border-border-subtle bg-sidebar p-2 flex flex-col items-center gap-2">
                <span className="size-5 rounded-[var(--radius-control)] bg-primary text-primary-foreground flex items-center justify-center text-3xs font-bold">
                  K
                </span>
                <span className="size-4 rounded-[var(--radius-control)] bg-muted" />
                <span className="size-4 rounded-[var(--radius-control)] bg-muted" />
                <span
                  className="size-4 rounded-[var(--radius-control)] mt-auto"
                  style={{ boxShadow: "0 0 0 2px var(--focus-ring)" }}
                />
              </div>

              {/* Mini canvas */}
              <div className="flex-1 p-3 space-y-2.5 bg-background">
                <div className="rounded-[var(--radius-card)] border border-border-subtle bg-card p-2.5 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-2xs font-semibold text-foreground">
                      Decision Card
                    </span>
                    <span
                      className="rounded px-1.5 py-0.5 text-3xs"
                      style={{
                        background: "var(--selection-bg)",
                        color: "var(--selection-fg)",
                      }}
                    >
                      Selected
                    </span>
                  </div>
                  <div className="flex items-end gap-1 h-9 pt-1" aria-hidden>
                    {[38, 64, 50, 96, 72, 84].map((pct, i) => (
                      <span
                        key={i}
                        className="flex-1 rounded-t-sm transition-all"
                        style={{
                          height: `${pct}%`,
                          backgroundColor:
                            i === 3 || i === 5
                              ? "var(--swatch-a)"
                              : "var(--border-subtle)",
                        }}
                      />
                    ))}
                  </div>
                </div>

                {/* Mini live graph path */}
                <div className="rounded-[var(--radius-card)] border border-border-subtle bg-card px-2.5 py-2 flex items-center justify-between">
                  <svg width="112" height="24" viewBox="0 0 112 24" aria-hidden>
                    <line
                      x1="12"
                      y1="12"
                      x2="56"
                      y2="12"
                      stroke="var(--graph-edge-live)"
                      strokeWidth="2"
                      strokeDasharray="4 3"
                    />
                    <line
                      x1="56"
                      y1="12"
                      x2="100"
                      y2="12"
                      stroke="var(--border)"
                      strokeWidth="1.5"
                    />
                    <circle
                      cx="12"
                      cy="12"
                      r="5.5"
                      fill="var(--card)"
                      stroke="var(--graph-node-ring)"
                      strokeWidth="2.5"
                    />
                    <circle
                      cx="56"
                      cy="12"
                      r="5.5"
                      fill="var(--plan)"
                      stroke="var(--graph-node-ring)"
                      strokeWidth="2"
                    />
                    <circle
                      cx="100"
                      cy="12"
                      r="4.5"
                      fill="var(--muted)"
                      stroke="var(--border)"
                      strokeWidth="1.5"
                    />
                  </svg>
                  <button
                    type="button"
                    className="rounded-[var(--radius-control)] bg-primary px-2 py-1 text-3xs font-medium text-primary-foreground"
                  >
                    Save
                  </button>
                </div>

                <div
                  className="rounded-[var(--radius-control)] border border-border bg-card px-2 py-1 font-mono text-3xs text-muted-foreground"
                  style={{ boxShadow: "0 0 0 2px var(--focus-ring)" }}
                >
                  Search decisions…
                </div>
              </div>
            </div>
          </div>

          {/* Active summary card */}
          <div className="rounded-[var(--radius-card)] border border-border/80 bg-card/40 px-3 py-2.5 text-2xs font-mono text-muted-foreground space-y-1">
            <div className="flex justify-between">
              <span>Theme</span>
              <span className="text-foreground">
                {customThemeColor ? `Custom (${themeTintStrength}%)` : activePalette.label}
              </span>
            </div>
            <div className="flex justify-between">
              <span>Accent</span>
              <span className="text-foreground">{accentColor ?? "Theme default"}</span>
            </div>
            <div className="flex justify-between">
              <span>Scale / Radius</span>
              <span className="text-foreground capitalize">
                {uiScale === "compact" ? "90%" : uiScale === "large" ? "110%" : "100%"} · {cornerRadius}
              </span>
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
};
