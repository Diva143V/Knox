export type RemoteRole = "viewer" | "member" | "admin";

export interface RemoteMember {
  subject: string;
  display_name: string;
  email?: string | null;
  org: string;
  role: RemoteRole;
  teams: string[];
  active: boolean;
}

export interface RemoteTokenSummary {
  id: string;
  label: string;
  subject: string;
  org: string;
  scopes: string[];
  teams: string[];
  revoked: boolean;
  expires_at?: number | null;
}

export interface RemoteAuditEntry {
  timestamp?: string;
  actor: string;
  action: string;
  target: string;
  org?: string;
}

export interface AdminRequestSpec {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
}

/** Validates and normalizes a `knox-gateway` base URL (http/https only, no trailing slash). */
export function normalizeGatewayUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) {
    throw new Error("Gateway URL is required.");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Gateway URL must be a valid http:// or https:// URL.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Gateway URL must use http:// or https://.");
  }
  return trimmed;
}

/** Builds a fetch-compatible request descriptor for a `knox-gateway` `/admin/*` endpoint. */
export function buildAdminRequest(
  baseUrl: string,
  token: string,
  path: string,
  options: { method?: string; body?: unknown } = {}
): AdminRequestSpec {
  const cleanBase = normalizeGatewayUrl(baseUrl);
  const cleanToken = token.trim();
  if (!cleanToken) {
    throw new Error("Admin bearer token is required.");
  }
  const cleanPath = path.startsWith("/") ? path : `/${path}`;
  const method = options.method ?? "GET";
  const headers: Record<string, string> = {
    Authorization: `Bearer ${cleanToken}`,
  };
  let body: string | undefined;
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(options.body);
  }
  return {
    url: `${cleanBase}${cleanPath}`,
    method,
    headers,
    body,
  };
}

/** Extracts the `members` array from a `GET /admin/members` response payload. */
export function parseAdminMembersResponse(payload: unknown): RemoteMember[] {
  if (!payload || typeof payload !== "object") return [];
  const members = (payload as { members?: unknown }).members;
  if (!Array.isArray(members)) return [];
  return members.filter(
    (item): item is RemoteMember =>
      Boolean(item) && typeof item === "object" && typeof (item as RemoteMember).subject === "string"
  );
}

/** Extracts the `tokens` array from a `GET /admin/tokens` response payload. */
export function parseAdminTokensResponse(payload: unknown): RemoteTokenSummary[] {
  if (!payload || typeof payload !== "object") return [];
  const tokens = (payload as { tokens?: unknown }).tokens;
  if (!Array.isArray(tokens)) return [];
  return tokens.filter(
    (item): item is RemoteTokenSummary =>
      Boolean(item) && typeof item === "object" && typeof (item as RemoteTokenSummary).id === "string"
  );
}

/** Extracts the `audit` array from a `GET /admin/audit` response payload. */
export function parseAdminAuditResponse(payload: unknown): RemoteAuditEntry[] {
  if (!payload || typeof payload !== "object") return [];
  const audit = (payload as { audit?: unknown }).audit;
  if (!Array.isArray(audit)) return [];
  return audit.filter(
    (item): item is RemoteAuditEntry =>
      Boolean(item) && typeof item === "object" && typeof (item as RemoteAuditEntry).action === "string"
  );
}
