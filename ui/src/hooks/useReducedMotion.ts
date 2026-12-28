import { useEffect, useState } from "react";
import { useKnoxStore } from "@/store/useKnoxStore";

function querySystemReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Single source of truth for reduced motion across JS camera transitions,
 * SVG `<animateMotion>` flow dots, and timeline autoplay. Honors both the OS
 * `prefers-reduced-motion: reduce` media query and the in-app Appearance →
 * Reduced Motion override (`.knox-reduced-motion` / `userSettings.reducedMotion`).
 */
export function useReducedMotion(): boolean {
  const userPref = useKnoxStore((s) => s.userSettings.reducedMotion);
  const [systemReduced, setSystemReduced] = useState<boolean>(querySystemReducedMotion);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const mql = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = (event: MediaQueryListEvent) => setSystemReduced(event.matches);
    setSystemReduced(mql.matches);
    if (typeof mql.addEventListener === "function") {
      mql.addEventListener("change", onChange);
      return () => mql.removeEventListener("change", onChange);
    }
    return undefined;
  }, []);

  return userPref === "on" || systemReduced;
}
