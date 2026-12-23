import React, { useEffect } from "react";
import { AppShell } from "@/components/layout/AppShell";
import { useKnoxStore } from "@/store/useKnoxStore";
import {
  initThemeListener,
  applyTheme,
  applyThemePalette,
  applyAccent,
  applyUiScale,
  applyCornerRadius,
  applyReducedMotion,
  resolveTheme,
  getStoredThemePreference,
} from "@/lib/theme";
import { DEFAULT_ACCENT_TARGETS } from "@/types/ui";

export const App: React.FC = () => {
  const resolvedTheme = useKnoxStore((s) => s.resolvedTheme);
  const themePalette = useKnoxStore((s) => s.userSettings.themePalette ?? "graphite");
  const customThemeColor = useKnoxStore((s) => s.userSettings.customThemeColor ?? null);
  const themeTintStrength = useKnoxStore((s) => s.userSettings.themeTintStrength ?? 12);
  const accentColor = useKnoxStore((s) => s.userSettings.accentColor ?? null);
  const accentTargets = useKnoxStore(
    (s) => s.userSettings.accentTargets ?? DEFAULT_ACCENT_TARGETS
  );
  const uiScale = useKnoxStore((s) => s.userSettings.uiScale ?? "default");
  const cornerRadius = useKnoxStore((s) => s.userSettings.cornerRadius ?? "balanced");
  const reducedMotion = useKnoxStore((s) => s.userSettings.reducedMotion ?? "system");
  const enableGlowFx = useKnoxStore((s) => s.userSettings.enableGlowFx);

  useEffect(() => {
    const initialPref = getStoredThemePreference();
    applyTheme(resolveTheme(initialPref));

    const cleanup = initThemeListener((systemResolved) => {
      const currentPref = useKnoxStore.getState().theme;
      if (currentPref === "system") {
        applyTheme(systemResolved);
        useKnoxStore.setState({ resolvedTheme: systemResolved });
      }
    });

    return cleanup;
  }, []);

  useEffect(() => {
    applyThemePalette(themePalette, customThemeColor, themeTintStrength, resolvedTheme);
  }, [themePalette, customThemeColor, themeTintStrength, resolvedTheme]);

  useEffect(() => {
    applyAccent(accentColor, accentTargets);
    return () => {
      applyAccent(null);
    };
  }, [accentColor, accentTargets]);

  useEffect(() => {
    applyUiScale(uiScale);
  }, [uiScale]);

  useEffect(() => {
    applyCornerRadius(cornerRadius);
  }, [cornerRadius]);

  useEffect(() => {
    applyReducedMotion(reducedMotion);
  }, [reducedMotion]);

  useEffect(() => {
    document.documentElement.classList.toggle("knox-fx", enableGlowFx);
    return () => {
      document.documentElement.classList.remove("knox-fx");
    };
  }, [enableGlowFx]);

  return <AppShell />;
};

export default App;
