//! Type-safe IPC service layer communicating with Knox Rust backend.

import { getKnoxTransport, type KnoxTransport } from "./knox-transport";

export type { KnoxTransport };

export const KnoxAPI: KnoxTransport = new Proxy({} as KnoxTransport, {
  get(_target, prop: string | symbol) {
    if (typeof prop !== "string") return undefined;
    const adapter = getKnoxTransport();
    const value = adapter[prop as keyof KnoxTransport];
    if (typeof value === "function") {
      return (value as (...args: unknown[]) => unknown).bind(adapter);
    }
    return value;
  },
});