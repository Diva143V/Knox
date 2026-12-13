//! Type-safe IPC service layer communicating with Knox Rust backend.

import { getKnoxTransport, type KnoxTransport } from "./knox-transport";

export type { KnoxTransport };

/** Filters for `query_actions` IPC (transport-only; mirrors Rust `QueryActionsParams`). */
export interface QueryActionsInput {
  search?: string | null;
  project?: string | null;
  filePath?: string | null;
  file_path?: string | null;
  actor?: string | null;
  actionType?: string | null;
  action_type?: string | null;
  since?: string | null;
  currentOnly?: boolean | null;
  current_only?: boolean | null;
  limit?: number | null;
  significance?: string | null;
  isResolved?: boolean | null;
  is_resolved?: boolean | null;
}

/** Partial config patch for `update_config` IPC (mirrors Rust `UpdateConfigParams`). */
export interface UpdateConfigInput {
  sessionTimeoutSeconds?: number;
  session_timeout_seconds?: number;
  globalMode?: boolean;
  global_mode?: boolean;
  kgPath?: string;
  kg_path?: string;
  modelProfile?: string;
  model_profile?: string;
  modelEndpoint?: string | null;
  model_endpoint?: string | null;
  modelApiKey?: string | null;
  model_api_key?: string | null;
  embeddingModel?: string | null;
  embedding_model?: string | null;
  chatModel?: string | null;
  chat_model?: string | null;
  allowCloudEgress?: boolean;
  allow_cloud_egress?: boolean;
  strayDbPrompted?: boolean;
  stray_db_prompted?: boolean;
}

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