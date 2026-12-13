import type { KnoxTransport } from "./types";

type DemoApi = typeof import("../demo").DemoAPI;

let demoApiPromise: Promise<DemoApi> | null = null;

function loadDemoApi(): Promise<DemoApi> {
  if (!demoApiPromise) {
    demoApiPromise = import("../demo").then((m) => m.DemoAPI);
  }
  return demoApiPromise;
}

/** Lazily delegates to bundled demo fixtures (web preview / VITE_DEMO). */
export function createDemoAdapter(): KnoxTransport {
  return new Proxy({} as KnoxTransport, {
    get(_target, prop: string | symbol) {
      if (typeof prop !== "string") return undefined;
      return async (...args: unknown[]) => {
        const api = await loadDemoApi();
        const value = api[prop as keyof DemoApi];
        if (typeof value === "function") {
          return (value as (...a: unknown[]) => unknown).apply(api, args);
        }
        return value;
      };
    },
  });
}