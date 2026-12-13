import { createDemoAdapter } from "./demo-adapter";
import { isDemo } from "./runtime";
import { tauriAdapter } from "./tauri-adapter";

export type { KnoxTransport } from "./types";
export { isDemo, isTauri } from "./runtime";

let transport: import("./types").KnoxTransport | null = null;

export function getKnoxTransport(): import("./types").KnoxTransport {
  if (!transport) {
    transport = isDemo ? createDemoAdapter() : tauriAdapter;
  }
  return transport;
}