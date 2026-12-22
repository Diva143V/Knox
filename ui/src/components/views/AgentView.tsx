import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  FileCode,
  HelpCircle,
  Loader2,
  RefreshCw,
  Send,
  ShieldAlert,
} from "lucide-react";
import { KnoxAPI } from "@/services/api";
import { useKnoxStore } from "@/store/useKnoxStore";
import type { KnoxAction } from "@/types/knox";
import { ActionBadge } from "@/components/ui/ActionBadge";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";

export interface AgentCitation {
  action_id: string;
  summary: string;
  action_type?: string;
  files?: string[];
  file?: string | null;
}

export interface GroundedMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  citations: AgentCitation[];
  grounded: boolean;
}

export interface AgentAskResult {
  answer: string;
  citations: (string | AgentCitation)[];
  grounded: boolean;
}

export interface AgentViewProps {
  egressEnabled: boolean;
  openDoubts?: { id: string; summary: string }[];
  onAsk?: (question: string, requireRemote: boolean) => Promise<AgentAskResult>;
  onSelectCitation?: (nodeId: string) => void;
}

export const INSUFFICIENT_EVIDENCE = "Insufficient graph evidence";

export const ARCHITECTURAL_AUDIT_PROMPT = [
  "Perform a graph-grounded architectural audit of the current repository state.",
  "Cite every claim using exact [action_id] references from Knox.",
  "Cover:",
  "1. Core architectural decisions and their rationale ([action_id]).",
  "2. Affected files and subsystem boundaries.",
  "3. Key technical risks, open doubts, or superseded decisions.",
  "4. Rejected alternatives recorded in the graph and why they were dropped.",
  "If the graph lacks evidence for any section, state 'Insufficient graph evidence' explicitly.",
].join("\n");

export const SESSION_HANDOVER_PROMPT = [
  "Produce a structured, graph-grounded session handover summary for the next agent or developer.",
  "Cite every claim using exact [action_id] references from Knox.",
  "Include:",
  "1. Recent completed changes and affected files ([action_id]).",
  "2. Active architectural constraints and rejected alternatives to avoid revisiting.",
  "3. Unresolved doubts, blockers, or verification gaps.",
  "4. Recommended next actions grounded in recent causal ancestry.",
  "If the graph lacks evidence for any section, state 'Insufficient graph evidence' explicitly.",
].join("\n");

function formatError(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

export const AgentView: React.FC<AgentViewProps> = ({
  egressEnabled,
  openDoubts: propOpenDoubts = [],
  onAsk,
  onSelectCitation,
}) => {
  const { actions, activeProjectScope, setSelectedAction, setActiveTab, refreshDataQuietly } =
    useKnoxStore();

  const [prompt, setPrompt] = useState("");
  const [useRemote, setUseRemote] = useState(false);
  const [busy, setBusy] = useState(false);
  const [messages, setMessages] = useState<GroundedMessage[]>([]);

  const [doubts, setDoubts] = useState<KnoxAction[]>([]);
  const [doubtsLoading, setDoubtsLoading] = useState(false);
  const [doubtsError, setDoubtsError] = useState<string | null>(null);
  const [doubtsLoaded, setDoubtsLoaded] = useState(false);
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [resolutionNote, setResolutionNote] = useState("");
  const [resolveBusyId, setResolveBusyId] = useState<string | null>(null);
  const [resolveMessage, setResolveMessage] = useState<{
    kind: "success" | "error";
    text: string;
  } | null>(null);

  const actionById = useMemo(() => {
    const map = new Map<string, KnoxAction>();
    for (const a of actions) {
      map.set(a.id, a);
    }
    return map;
  }, [actions]);

  const enrichCitations = useCallback(
    (raw: (string | AgentCitation)[]): AgentCitation[] => {
      return raw.map((item) => {
        if (typeof item === "string") {
          const match = actionById.get(item);
          return {
            action_id: item,
            summary: match?.summary ?? "Recorded graph node",
            action_type: match?.action_type,
            files: match?.files ?? [],
          };
        }
        const match = actionById.get(item.action_id);
        const files =
          item.files && item.files.length > 0
            ? item.files
            : item.file
              ? [item.file]
              : (match?.files ?? []);
        return {
          action_id: item.action_id,
          summary: item.summary || match?.summary || "Recorded graph node",
          action_type: item.action_type ?? match?.action_type,
          files,
        };
      });
    },
    [actionById]
  );

  const loadDoubts = useCallback(async () => {
    setDoubtsLoading(true);
    setDoubtsError(null);
    try {
      const res = await KnoxAPI.queryActions({
        actionType: "doubt",
        isResolved: false,
        currentOnly: true,
        project: activeProjectScope ?? null,
        limit: 25,
      });
      setDoubts(res.results ?? []);
      setDoubtsLoaded(true);
    } catch (err) {
      setDoubtsError(formatError(err));
    } finally {
      setDoubtsLoading(false);
    }
  }, [activeProjectScope]);

  useEffect(() => {
    let cancelled = false;
    setDoubtsLoading(true);
    setDoubtsError(null);
    KnoxAPI.queryActions({
      actionType: "doubt",
      isResolved: false,
      currentOnly: true,
      project: activeProjectScope ?? null,
      limit: 25,
    })
      .then((res) => {
        if (!cancelled) {
          setDoubts(res.results ?? []);
          setDoubtsLoaded(true);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setDoubtsError(formatError(err));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setDoubtsLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activeProjectScope]);

  const displayedDoubts = useMemo(() => {
    if (doubtsLoaded) {
      return doubts.map((d) => ({
        id: d.id,
        summary: d.summary,
        files: d.files ?? [],
      }));
    }
    return propOpenDoubts.map((d) => ({
      id: d.id,
      summary: d.summary,
      files: actionById.get(d.id)?.files ?? [],
    }));
  }, [doubtsLoaded, doubts, propOpenDoubts, actionById]);

  const handleOpenCitation = (nodeId: string) => {
    if (onSelectCitation) {
      onSelectCitation(nodeId);
      return;
    }
    const match = actionById.get(nodeId);
    if (match) {
      setSelectedAction(match);
    }
    setActiveTab("graph");
  };

  const handleResolveDoubt = async (doubtId: string) => {
    const note = resolutionNote.trim();
    if (!note) {
      setResolveMessage({
        kind: "error",
        text: "Enter a resolution note before marking this doubt resolved.",
      });
      return;
    }
    setResolveBusyId(doubtId);
    setResolveMessage(null);
    try {
      await KnoxAPI.resolveDoubt({
        doubtId,
        resolutionNote: note,
      });
      setResolvingId(null);
      setResolutionNote("");
      setResolveMessage({
        kind: "success",
        text: `Resolved doubt ${doubtId.slice(0, 8)}.`,
      });
      await Promise.all([loadDoubts(), refreshDataQuietly()]);
    } catch (err) {
      setResolveMessage({
        kind: "error",
        text: `Failed to resolve doubt: ${formatError(err)}`,
      });
    } finally {
      setResolveBusyId(null);
    }
  };

  const submit = async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || busy) return;
    if (useRemote && !egressEnabled) {
      setMessages((prev) => [
        ...prev,
        {
          id: `${Date.now()}-u`,
          role: "user",
          content: trimmed,
          citations: [],
          grounded: true,
        },
        {
          id: `${Date.now()}-a`,
          role: "assistant",
          content: "Egress Gate is disabled (projects.egress = 0); remote model calls are blocked.",
          citations: [],
          grounded: false,
        },
      ]);
      return;
    }

    setBusy(true);
    setMessages((prev) => [
      ...prev,
      { id: `${Date.now()}-u`, role: "user", content: trimmed, citations: [], grounded: true },
    ]);
    setPrompt("");
    try {
      const result = onAsk
        ? await onAsk(trimmed, useRemote)
        : { answer: INSUFFICIENT_EVIDENCE, citations: [], grounded: false };
      const citations = enrichCitations(result.citations ?? []);
      const isGrounded = Boolean(result.grounded) && citations.length > 0;
      setMessages((prev) => [
        ...prev,
        {
          id: `${Date.now()}-a`,
          role: "assistant",
          content: citations.length > 0 ? result.answer : result.answer || INSUFFICIENT_EVIDENCE,
          citations,
          grounded: isGrounded,
        },
      ]);
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        {
          id: `${Date.now()}-a`,
          role: "assistant",
          content: `Request failed: ${formatError(err)}`,
          citations: [],
          grounded: false,
        },
      ]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex h-full flex-col gap-4 p-4 sm:p-5 text-foreground overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3 shrink-0">
        <div>
          <h2 className="text-base font-semibold text-foreground">
            Graph-Grounded Agent Copilot
          </h2>
          <p className="text-xs text-muted-foreground">
            Answers require citations from Code or Decision layer nodes.
          </p>
        </div>
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          <input
            type="checkbox"
            checked={useRemote}
            disabled={!egressEnabled}
            onChange={(e) => setUseRemote(e.target.checked)}
            className="accent-primary"
          />
          <span>Remote BYOK</span>
          {!egressEnabled && (
            <Badge variant="warning" className="gap-1">
              <ShieldAlert className="size-3" aria-hidden />
              egress=0 locked
            </Badge>
          )}
        </label>
      </div>

      {/* Structured Prompt Templates */}
      <div className="flex flex-wrap items-center gap-2 shrink-0">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => void submit(ARCHITECTURAL_AUDIT_PROMPT)}
          title="Run structured architectural audit requesting [action_id] citations, risks, and rejected alternatives"
        >
          Architectural Audit
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => void submit(SESSION_HANDOVER_PROMPT)}
          title="Generate structured session handover requesting [action_id] citations, constraints, and open doubts"
        >
          Session Handover
        </Button>
        {displayedDoubts.length > 0 && (
          <Badge variant="warning" className="gap-1">
            <HelpCircle className="size-3" aria-hidden />
            {displayedDoubts.length} open doubt(s)
          </Badge>
        )}
      </div>

      <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_320px] gap-4">
        {/* Chat Transcript & Citations */}
        <div className="flex flex-col min-h-0 gap-3">
          <div className="flex-1 space-y-3 overflow-y-auto rounded-lg border border-border bg-background p-3">
            {messages.length === 0 && (
              <p className="text-xs text-muted-foreground">
                Ask a question grounded in your Knox Decision Layer and Code Layer, or launch a
                structured template above.
              </p>
            )}
            {messages.map((msg) => (
              <div
                key={msg.id}
                className={`rounded-lg p-3 text-xs border ${
                  msg.role === "user"
                    ? "ml-8 bg-primary/15 border-primary/40 text-foreground"
                    : msg.grounded
                      ? "mr-6 bg-card border-border text-foreground"
                      : "mr-6 bg-warning/15 border-warning/40 text-foreground"
                }`}
              >
                {msg.role === "assistant" && msg.citations.length === 0 && (
                  <div className="mb-2 flex items-center gap-2">
                    <Badge variant="warning" className="gap-1">
                      <AlertTriangle className="size-3" aria-hidden />
                      {INSUFFICIENT_EVIDENCE}
                    </Badge>
                  </div>
                )}

                <div className="whitespace-pre-wrap leading-relaxed">{msg.content}</div>

                {msg.citations.length > 0 && (
                  <div className="mt-3 pt-2.5 border-t border-border-subtle space-y-2">
                    <div className="text-2xs font-mono uppercase tracking-wide text-muted-foreground">
                      Subgraph Citations ({msg.citations.length})
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {msg.citations.map((cit) => (
                        <div
                          key={cit.action_id}
                          className="rounded-md border border-border bg-background p-2.5 space-y-1.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            {cit.action_type ? (
                              <ActionBadge type={cit.action_type} className="text-3xs px-1.5 py-0" />
                            ) : (
                              <Badge variant="secondary" className="text-3xs">
                                node
                              </Badge>
                            )}
                            <span className="font-mono text-3xs text-muted-foreground truncate">
                              {cit.action_id.slice(0, 12)}
                            </span>
                          </div>
                          <p className="text-xs text-foreground line-clamp-2 leading-snug">
                            {cit.summary}
                          </p>
                          {cit.files && cit.files.length > 0 && (
                            <div className="flex items-center gap-1 text-3xs font-mono text-muted-foreground truncate">
                              <FileCode className="size-3 shrink-0" aria-hidden />
                              <span className="truncate" title={cit.files.join(", ")}>
                                {cit.files[0]}
                                {cit.files.length > 1 ? ` +${cit.files.length - 1}` : ""}
                              </span>
                            </div>
                          )}
                          <div className="pt-1">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => handleOpenCitation(cit.action_id)}
                              className="w-full h-7 text-2xs gap-1"
                            >
                              <ExternalLink className="size-3" aria-hidden />
                              Open in Graph
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submit(prompt);
            }}
            className="flex gap-2 shrink-0"
          >
            <input
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="Ask about decisions, callers, or guardrails..."
              className="flex-1 rounded-md border border-border bg-card px-3 py-2 text-xs text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none"
            />
            <Button type="submit" variant="primary" disabled={busy} loading={busy}>
              {!busy && <Send className="size-3.5" aria-hidden />}
              {busy ? "Thinking…" : "Ask"}
            </Button>
          </form>
        </div>

        {/* Inline Open Doubts Panel */}
        <aside className="flex flex-col min-h-0 rounded-lg border border-border bg-card overflow-hidden">
          <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2.5 shrink-0">
            <div className="flex items-center gap-1.5">
              <HelpCircle className="size-3.5 text-warning" aria-hidden />
              <h3 className="text-xs font-semibold text-foreground">Open Doubts</h3>
              <Badge variant="secondary" className="text-3xs">
                {displayedDoubts.length}
              </Badge>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => void loadDoubts()}
              disabled={doubtsLoading}
              aria-label="Refresh open doubts"
              className="h-6 px-1.5"
            >
              <RefreshCw className={`size-3 ${doubtsLoading ? "animate-spin" : ""}`} />
            </Button>
          </div>

          <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
            {resolveMessage && (
              <div
                role={resolveMessage.kind === "error" ? "alert" : "status"}
                className={`rounded-md border px-2.5 py-2 text-xs flex items-start gap-2 ${
                  resolveMessage.kind === "success"
                    ? "border-success/40 bg-success/15 text-success"
                    : "border-danger/40 bg-danger/15 text-danger"
                }`}
              >
                {resolveMessage.kind === "success" ? (
                  <CheckCircle2 className="size-3.5 shrink-0 mt-0.5" aria-hidden />
                ) : (
                  <AlertTriangle className="size-3.5 shrink-0 mt-0.5" aria-hidden />
                )}
                <span>{resolveMessage.text}</span>
              </div>
            )}

            {doubtsError && (
              <div
                role="alert"
                className="rounded-md border border-danger/40 bg-danger/15 px-2.5 py-2 text-xs text-danger space-y-1.5"
              >
                <div className="flex items-start gap-2">
                  <AlertTriangle className="size-3.5 shrink-0 mt-0.5" aria-hidden />
                  <span>Failed to load doubts: {doubtsError}</span>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void loadDoubts()}
                  className="h-6 text-2xs"
                >
                  Retry
                </Button>
              </div>
            )}

            {doubtsLoading && !doubtsLoaded ? (
              <div className="flex items-center gap-2 text-xs text-muted-foreground py-4 justify-center">
                <Loader2 className="size-3.5 animate-spin" aria-hidden />
                <span>Loading open doubts…</span>
              </div>
            ) : displayedDoubts.length === 0 ? (
              <div className="text-xs text-muted-foreground py-4 text-center">
                No open doubts recorded.
              </div>
            ) : (
              displayedDoubts.map((doubt) => {
                const isEditing = resolvingId === doubt.id;
                const isBusy = resolveBusyId === doubt.id;
                return (
                  <div
                    key={doubt.id}
                    className="rounded-md border border-border bg-background p-2.5 space-y-2 text-xs"
                  >
                    <p className="text-foreground leading-snug">{doubt.summary}</p>
                    {doubt.files.length > 0 && (
                      <div className="flex items-center gap-1 text-3xs font-mono text-muted-foreground truncate">
                        <FileCode className="size-3 shrink-0" aria-hidden />
                        <span className="truncate">{doubt.files[0]}</span>
                      </div>
                    )}
                    {isEditing ? (
                      <div className="space-y-1.5">
                        <textarea
                          value={resolutionNote}
                          onChange={(e) => setResolutionNote(e.target.value)}
                          placeholder="Resolution note…"
                          rows={2}
                          className="w-full rounded-md border border-border bg-card px-2 py-1.5 text-xs text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none resize-none"
                        />
                        <div className="flex gap-1.5">
                          <Button
                            type="button"
                            variant="primary"
                            size="sm"
                            loading={isBusy}
                            disabled={isBusy}
                            onClick={() => void handleResolveDoubt(doubt.id)}
                            className="flex-1 h-7 text-2xs"
                          >
                            Confirm Resolve
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            disabled={isBusy}
                            onClick={() => {
                              setResolvingId(null);
                              setResolutionNote("");
                            }}
                            className="h-7 text-2xs"
                          >
                            Cancel
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex items-center gap-1.5">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            setResolvingId(doubt.id);
                            setResolutionNote("");
                            setResolveMessage(null);
                          }}
                          className="h-7 text-2xs flex-1"
                        >
                          Resolve
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => handleOpenCitation(doubt.id)}
                          className="h-7 text-2xs px-2"
                          title="Open doubt in Graph view"
                        >
                          <ExternalLink className="size-3" aria-hidden />
                        </Button>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </aside>
      </div>
    </div>
  );
};
