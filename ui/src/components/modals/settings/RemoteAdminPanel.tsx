import React, { useState } from "react";
import { Globe, KeyRound, RefreshCw, Shield, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { useKnoxStore } from "@/store/useKnoxStore";
import {
  buildAdminRequest,
  parseAdminAuditResponse,
  parseAdminMembersResponse,
  parseAdminTokensResponse,
  type RemoteAuditEntry,
  type RemoteMember,
  type RemoteRole,
  type RemoteTokenSummary,
} from "./peopleAdmin";

export const RemoteAdminPanel: React.FC = () => {
  const { showToast } = useKnoxStore();
  const [gatewayUrl, setGatewayUrl] = useState("http://127.0.0.1:8787");
  const [adminToken, setAdminToken] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [members, setMembers] = useState<RemoteMember[]>([]);
  const [tokens, setTokens] = useState<RemoteTokenSummary[]>([]);
  const [audit, setAudit] = useState<RemoteAuditEntry[]>([]);

  const [newSubject, setNewSubject] = useState("");
  const [newRole, setNewRole] = useState<RemoteRole>("member");
  const [newTeams, setNewTeams] = useState("");

  const callAdmin = async (path: string, options?: { method?: string; body?: unknown }) => {
    const spec = buildAdminRequest(gatewayUrl, adminToken, path, options);
    const resp = await fetch(spec.url, {
      method: spec.method,
      headers: spec.headers,
      body: spec.body,
    });
    const text = await resp.text();
    const json = text ? (JSON.parse(text) as unknown) : {};
    if (!resp.ok) {
      const msg =
        typeof json === "object" && json && "error" in json
          ? String((json as { error: unknown }).error)
          : `HTTP ${resp.status}`;
      throw new Error(msg);
    }
    return json;
  };

  const refreshAll = async () => {
    setLoading(true);
    setError(null);
    try {
      const [mPayload, tPayload, aPayload] = await Promise.all([
        callAdmin("/admin/members"),
        callAdmin("/admin/tokens"),
        callAdmin("/admin/audit"),
      ]);
      setMembers(parseAdminMembersResponse(mPayload));
      setTokens(parseAdminTokensResponse(tPayload));
      setAudit(parseAdminAuditResponse(aPayload));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  const handleUpsertMember = async (e: React.FormEvent) => {
    e.preventDefault();
    const subject = newSubject.trim();
    if (!subject) {
      showToast("Enter a member subject.");
      return;
    }
    setError(null);
    try {
      const teams = newTeams
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      await callAdmin("/admin/members", {
        method: "POST",
        body: { subject, display_name: subject, role: newRole, teams },
      });
      setNewSubject("");
      setNewTeams("");
      showToast(`Saved remote member ${subject}.`);
      await refreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleToggleMemberActive = async (member: RemoteMember) => {
    setError(null);
    try {
      await callAdmin("/admin/members/active", {
        method: "POST",
        body: { subject: member.subject, active: !member.active },
      });
      await refreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRevokeToken = async (tokenId: string) => {
    setError(null);
    try {
      await callAdmin("/admin/tokens/revoke", {
        method: "POST",
        body: { id: tokenId },
      });
      showToast("Token revoked.");
      await refreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="space-y-5">
      <div className="rounded-lg border border-border bg-card p-4 space-y-3">
        <div className="text-xs font-semibold flex items-center gap-1.5">
          <Globe className="size-3.5 text-primary" />
          Connect to Remote knox-gateway
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label className="block space-y-1">
            <span className="text-[11px] text-muted-foreground">Gateway URL</span>
            <input
              type="url"
              value={gatewayUrl}
              onChange={(e) => setGatewayUrl(e.target.value)}
              placeholder="http://127.0.0.1:8787"
              className="w-full h-8 px-2.5 rounded-md border border-border bg-background text-xs font-mono"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-[11px] text-muted-foreground">Admin Bearer Token</span>
            <input
              type="password"
              value={adminToken}
              onChange={(e) => setAdminToken(e.target.value)}
              placeholder="knox_admin_..."
              className="w-full h-8 px-2.5 rounded-md border border-border bg-background text-xs font-mono"
            />
          </label>
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] text-muted-foreground">
            Token stays in memory only and is never saved to disk.
          </span>
          <Button
            type="button"
            variant="primary"
            size="sm"
            onClick={refreshAll}
            disabled={loading}
            className="text-xs gap-1.5"
          >
            <RefreshCw className="size-3.5" />
            {loading ? "Loading…" : "Load /admin"}
          </Button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger"
        >
          {error}
        </div>
      )}

      <div className="rounded-lg border border-border bg-card overflow-hidden">
        <div className="px-4 py-2.5 border-b border-border bg-muted/30 flex items-center justify-between">
          <span className="text-xs font-medium flex items-center gap-1.5">
            <Shield className="size-3.5 text-primary" />
            Remote Members ({members.length})
          </span>
        </div>
        {members.length === 0 ? (
          <div className="p-4 text-xs text-muted-foreground">
            Connect and click Load /admin to inspect remote org members.
          </div>
        ) : (
          <ul className="divide-y divide-border">
            {members.map((m) => (
              <li
                key={`${m.org}:${m.subject}`}
                className="px-4 py-2.5 flex items-center justify-between gap-2 text-xs"
              >
                <div className="min-w-0">
                  <div className="font-medium truncate">
                    {m.display_name}{" "}
                    <span className="text-muted-foreground font-mono">({m.subject})</span>
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    {m.role} · {m.active ? "active" : "deactivated"}
                    {m.teams.length > 0 && ` · teams: ${m.teams.join(", ")}`}
                  </div>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="text-[11px] h-7"
                  onClick={() => handleToggleMemberActive(m)}
                >
                  {m.active ? "Deactivate" : "Reactivate"}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <form
        onSubmit={handleUpsertMember}
        className="rounded-lg border border-border bg-card p-4 space-y-3"
      >
        <div className="text-xs font-semibold flex items-center gap-1.5">
          <UserPlus className="size-3.5 text-primary" />
          Add or Update Remote Member
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <input
            type="text"
            value={newSubject}
            onChange={(e) => setNewSubject(e.target.value)}
            placeholder="subject (e.g. carol)"
            className="h-8 px-2.5 rounded-md border border-border bg-background text-xs"
          />
          <input
            type="text"
            value={newTeams}
            onChange={(e) => setNewTeams(e.target.value)}
            placeholder="teams (comma-separated)"
            className="h-8 px-2.5 rounded-md border border-border bg-background text-xs"
          />
          <select
            value={newRole}
            onChange={(e) => setNewRole(e.target.value as RemoteRole)}
            className="h-8 px-2 rounded-md border border-border bg-background text-xs"
          >
            <option value="viewer">Viewer</option>
            <option value="member">Member</option>
            <option value="admin">Admin</option>
          </select>
        </div>
        <Button type="submit" variant="outline" size="sm" className="text-xs">
          Save Member
        </Button>
      </form>

      <div className="rounded-lg border border-border bg-card overflow-hidden">
        <div className="px-4 py-2.5 border-b border-border bg-muted/30 flex items-center justify-between">
          <span className="text-xs font-medium flex items-center gap-1.5">
            <KeyRound className="size-3.5 text-primary" />
            API Tokens ({tokens.length})
          </span>
        </div>
        {tokens.length === 0 ? (
          <div className="p-4 text-xs text-muted-foreground">No remote tokens loaded.</div>
        ) : (
          <ul className="divide-y divide-border">
            {tokens.map((tok) => (
              <li
                key={tok.id}
                className="px-4 py-2.5 flex items-center justify-between gap-2 text-xs"
              >
                <div className="min-w-0">
                  <div className="font-mono truncate">
                    {tok.id} <span className="text-muted-foreground">({tok.label || tok.subject})</span>
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    {tok.subject} · {tok.revoked ? "revoked" : "active"}
                  </div>
                </div>
                {!tok.revoked && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="text-[11px] h-7"
                    onClick={() => handleRevokeToken(tok.id)}
                  >
                    Revoke
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      {audit.length > 0 && (
        <div className="rounded-lg border border-border bg-card overflow-hidden">
          <div className="px-4 py-2.5 border-b border-border bg-muted/30 text-xs font-medium">
            Recent Admin Audit ({audit.length})
          </div>
          <ul className="divide-y divide-border max-h-40 overflow-y-auto">
            {audit.slice(0, 20).map((entry, idx) => (
              <li key={`${entry.action}-${idx}`} className="px-4 py-1.5 text-[11px] font-mono">
                {entry.actor} · {entry.action} · {entry.target}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
};
