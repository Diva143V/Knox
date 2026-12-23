import React, { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  UserPlus,
  Users,
  Trash2,
  Check,
  GitBranch,
  Globe,
  Shield,
  Copy,
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/cn";
import { useKnoxStore } from "@/store/useKnoxStore";
import { RemoteAdminPanel } from "./RemoteAdminPanel";

export type LocalRole = "viewer" | "member" | "admin";

export interface LocalPerson {
  id: string;
  handle: string;
  display_name: string;
  email?: string | null;
  role: LocalRole;
  teams: string[];
  color: string;
}

export interface PeopleRegistry {
  active_id?: string | null;
  people: LocalPerson[];
}

const STORAGE_KEY = "knox.people.registry.v1";
const COLOR_OPTIONS = ["#6366f1", "#10b981", "#f59e0b", "#ec4899", "#06b6d4", "#8b5cf6"];

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function readLocalFallback(): PeopleRegistry {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return JSON.parse(raw) as PeopleRegistry;
  } catch {
    // ignore storage errors
  }
  return { active_id: null, people: [] };
}

function writeLocalFallback(registry: PeopleRegistry): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(registry));
  } catch {
    // ignore storage errors
  }
}

export const PeopleTab: React.FC = () => {
  const { showToast } = useKnoxStore();
  const [section, setSection] = useState<"local" | "remote">("local");
  const [registry, setRegistry] = useState<PeopleRegistry>({ active_id: null, people: [] });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [handle, setHandle] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<LocalRole>("member");
  const [teamsInput, setTeamsInput] = useState("");
  const [color, setColor] = useState(COLOR_OPTIONS[0]);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const data = isTauriRuntime()
          ? await invoke<PeopleRegistry>("list_people")
          : readLocalFallback();
        if (!cancelled) {
          setRegistry(data);
          setLoadError(null);
        }
      } catch (err) {
        if (!cancelled) {
          if (isTauriRuntime()) {
            setLoadError(`Could not load ~/.knox/people.json: ${String(err)}`);
          } else {
            setRegistry(readLocalFallback());
          }
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  const persistFallback = (next: PeopleRegistry) => {
    setRegistry(next);
    writeLocalFallback(next);
  };

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = handle.trim().toLowerCase().replace(/[^a-z0-9-_]+/g, "-").replace(/^-+|-+$/g, "");
    if (!cleaned) {
      showToast("Enter a handle (e.g. alice).");
      return;
    }
    const teams = teamsInput
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);
    const finalDisplay = displayName.trim() || cleaned;

    if (isTauriRuntime()) {
      try {
        const updated = await invoke<PeopleRegistry>("add_person", {
          handle: cleaned,
          displayName: finalDisplay,
          email: email.trim() || null,
          role,
          teams,
          color,
        });
        setRegistry(updated);
      } catch (err) {
        showToast(`Failed to add person: ${String(err)}`);
        return;
      }
    } else {
      const id = `local:${cleaned}`;
      const person: LocalPerson = {
        id,
        handle: cleaned,
        display_name: finalDisplay,
        email: email.trim() || null,
        role,
        teams,
        color,
      };
      const existingIdx = registry.people.findIndex((p) => p.id === id);
      const people =
        existingIdx >= 0
          ? registry.people.map((p, i) => (i === existingIdx ? person : p))
          : [...registry.people, person];
      persistFallback({
        active_id: registry.active_id ?? id,
        people,
      });
    }

    setHandle("");
    setDisplayName("");
    setEmail("");
    setTeamsInput("");
    showToast(`Added ${finalDisplay}.`);
  };

  const handleSetActive = async (id: string) => {
    if (isTauriRuntime()) {
      try {
        const updated = await invoke<PeopleRegistry>("set_active_person", { id });
        setRegistry(updated);
      } catch (err) {
        showToast(`Failed to switch person: ${String(err)}`);
        return;
      }
    } else {
      persistFallback({ ...registry, active_id: id });
    }
    const chosen = registry.people.find((p) => p.id === id);
    showToast(`Active person set to ${chosen?.display_name ?? id}.`);
  };

  const handleRemove = async (id: string) => {
    if (isTauriRuntime()) {
      try {
        const updated = await invoke<PeopleRegistry>("remove_person", { id });
        setRegistry(updated);
      } catch (err) {
        showToast(`Failed to remove person: ${String(err)}`);
        return;
      }
    } else {
      const people = registry.people.filter((p) => p.id !== id);
      const active_id =
        registry.active_id === id ? (people[0]?.id ?? null) : registry.active_id;
      persistFallback({ active_id, people });
    }
    showToast("Person removed.");
  };

  const handleImportGit = async () => {
    if (!isTauriRuntime()) {
      showToast("Git import runs inside the desktop app.");
      return;
    }
    try {
      const [person, updated] = await invoke<[LocalPerson, PeopleRegistry]>(
        "import_local_person_from_git"
      );
      setRegistry(updated);
      showToast(`Imported ${person.display_name} from git/env.`);
    } catch (err) {
      showToast(`Git import failed: ${String(err)}`);
    }
  };

  const copyCommand = async (cmd: string) => {
    try {
      await navigator.clipboard.writeText(cmd);
      showToast("Copied command.");
    } catch {
      showToast("Copy failed.");
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold flex items-center gap-2">
            <Users className="size-4 text-primary" />
            People & Team Identity
          </h3>
          <p className="text-xs text-muted-foreground mt-0.5">
            Switch local authorship without env vars, or connect remote teammates via{" "}
            <code className="font-mono text-[11px]">knox-gateway</code>.
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={handleImportGit}
          className="text-xs gap-1.5 shrink-0"
        >
          <GitBranch className="size-3.5" />
          Import from Git
        </Button>
      </div>

      <div className="inline-flex rounded-md border border-border bg-muted/30 p-0.5 gap-0.5">
        <button
          type="button"
          onClick={() => setSection("local")}
          className={cn(
            "px-3 py-1 rounded text-xs font-medium transition-colors",
            section === "local"
              ? "bg-background text-foreground shadow-sm"
              : "text-muted-foreground hover:text-foreground"
          )}
        >
          Local Profiles
        </button>
        <button
          type="button"
          onClick={() => setSection("remote")}
          className={cn(
            "px-3 py-1 rounded text-xs font-medium transition-colors",
            section === "remote"
              ? "bg-background text-foreground shadow-sm"
              : "text-muted-foreground hover:text-foreground"
          )}
        >
          Remote Gateway (/admin)
        </button>
      </div>

      {section === "remote" ? (
        <RemoteAdminPanel />
      ) : (
        <>

      {/* Error banner (no silent fallback in desktop mode) */}
      {loadError && (
        <div
          role="alert"
          className="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger"
        >
          {loadError}
        </div>
      )}

      {/* Active roster */}
      <div className="rounded-lg border border-border bg-card overflow-hidden">
        <div className="px-4 py-2.5 border-b border-border bg-muted/30 flex items-center justify-between">
          <span className="text-xs font-medium">Local Profiles ({registry.people.length})</span>
          <span className="text-[11px] text-muted-foreground">Stored in ~/.knox/people.json</span>
        </div>

        {loading ? (
          <div className="p-4 text-xs text-muted-foreground">Loading profiles…</div>
        ) : registry.people.length === 0 ? (
          <div className="p-4 text-xs text-muted-foreground">
            No local profiles yet. Add a person below or import your identity from{" "}
            <code className="font-mono text-[11px]">git config user.email</code>.
          </div>
        ) : (
          <ul className="divide-y divide-border">
            {registry.people.map((person) => {
              const isActive = registry.active_id === person.id;
              return (
                <li
                  key={person.id}
                  className={cn(
                    "px-4 py-3 flex items-center justify-between gap-3",
                    isActive && "bg-primary/5"
                  )}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span
                      className="size-8 rounded-full flex items-center justify-center text-xs font-semibold text-white shrink-0"
                      style={{ backgroundColor: person.color || "#6366f1" }}
                      aria-hidden
                    >
                      {(person.display_name || person.handle).slice(0, 2).toUpperCase()}
                    </span>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-semibold truncate">{person.display_name}</span>
                        <span className="text-[11px] text-muted-foreground font-mono">
                          @{person.handle}
                        </span>
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-muted text-muted-foreground uppercase tracking-wide">
                          {person.role}
                        </span>
                        {isActive && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-primary/15 text-primary font-medium">
                            Active
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-muted-foreground truncate">
                        {person.email || "No email"}
                        {person.teams.length > 0 && ` · Teams: ${person.teams.join(", ")}`}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {!isActive && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => handleSetActive(person.id)}
                        className="text-xs gap-1 h-7"
                      >
                        <Check className="size-3" />
                        Use
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => handleRemove(person.id)}
                      className="h-7 w-7 p-0 text-muted-foreground hover:text-danger"
                      aria-label={`Remove ${person.display_name}`}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* Add Person form */}
      <form
        onSubmit={handleAdd}
        className="rounded-lg border border-border bg-card p-4 space-y-3"
      >
        <div className="text-xs font-semibold flex items-center gap-1.5">
          <UserPlus className="size-3.5 text-primary" />
          Add Person
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label className="block space-y-1">
            <span className="text-[11px] text-muted-foreground">Handle *</span>
            <input
              type="text"
              value={handle}
              onChange={(e) => setHandle(e.target.value)}
              placeholder="alice"
              className="w-full h-8 px-2.5 rounded-md border border-border bg-background text-xs focus:outline-none focus:ring-1 focus:ring-primary"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-[11px] text-muted-foreground">Display Name</span>
            <input
              type="text"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="Alice Chen"
              className="w-full h-8 px-2.5 rounded-md border border-border bg-background text-xs focus:outline-none focus:ring-1 focus:ring-primary"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-[11px] text-muted-foreground">Email</span>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="alice@acme.dev"
              className="w-full h-8 px-2.5 rounded-md border border-border bg-background text-xs focus:outline-none focus:ring-1 focus:ring-primary"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-[11px] text-muted-foreground">Teams (comma-separated)</span>
            <input
              type="text"
              value={teamsInput}
              onChange={(e) => setTeamsInput(e.target.value)}
              placeholder="platform, core"
              className="w-full h-8 px-2.5 rounded-md border border-border bg-background text-xs focus:outline-none focus:ring-1 focus:ring-primary"
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="flex items-center gap-3">
            <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <Shield className="size-3.5" />
              Role:
              <select
                value={role}
                onChange={(e) => setRole(e.target.value as LocalRole)}
                className="h-7 px-2 rounded border border-border bg-background text-xs text-foreground"
              >
                <option value="viewer">Viewer</option>
                <option value="member">Member</option>
                <option value="admin">Admin</option>
              </select>
            </label>
            <div className="flex items-center gap-1">
              {COLOR_OPTIONS.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setColor(c)}
                  className={cn(
                    "size-4 rounded-full border-2 transition-transform",
                    color === c ? "border-foreground scale-110" : "border-transparent"
                  )}
                  style={{ backgroundColor: c }}
                  aria-label={`Select color ${c}`}
                />
              ))}
            </div>
          </div>

          <Button type="submit" variant="primary" size="sm" className="text-xs px-4">
            Add Person
          </Button>
        </div>
      </form>

      {/* Self-hosted / easy-free team gateway guide */}
      <div className="rounded-lg border border-border bg-muted/20 p-4 space-y-2.5">
        <div className="text-xs font-semibold flex items-center gap-1.5">
          <Globe className="size-3.5 text-primary" />
          Remote Team Sync (Self-Hosted & Easy-Free)
        </div>
        <p className="text-[11px] text-muted-foreground">
          Drafts stay local. Decisions (<code className="font-mono">knox_record</code>) and
          handoffs (<code className="font-mono">knox_handoff</code>) sync through{" "}
          <code className="font-mono">knox-gateway</code> when connected.
        </p>
        {[
          {
            label: "Tailscale (free private mesh)",
            cmd: "docker compose -f crates/knox-gateway/docker-compose.yml --profile tailscale up -d",
          },
          {
            label: "Cloudflare Tunnel (free HTTPS)",
            cmd: "docker compose -f crates/knox-gateway/docker-compose.yml --profile cloudflared up -d",
          },
          {
            label: "VPS + Caddy (auto-HTTPS)",
            cmd: "docker compose -f crates/knox-gateway/docker-compose.yml --profile caddy up -d",
          },
        ].map((item) => (
          <div
            key={item.label}
            className="flex items-center justify-between gap-2 rounded border border-border bg-background px-2.5 py-1.5"
          >
            <div className="min-w-0">
              <div className="text-[10px] text-muted-foreground">{item.label}</div>
              <code className="text-[11px] font-mono truncate block">{item.cmd}</code>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-6 w-6 p-0 shrink-0"
              onClick={() => copyCommand(item.cmd)}
              aria-label={`Copy ${item.label} command`}
            >
              <Copy className="size-3" />
            </Button>
          </div>
        ))}
      </div>
        </>
      )}
    </div>
  );
};
