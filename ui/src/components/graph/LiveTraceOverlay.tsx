import React, { useState, useEffect, useCallback, useMemo } from "react";
import {
  Route,
  Sparkles,
  Play,
  Pause,
  RotateCcw,
  ChevronLeft,
  ChevronRight,
  X,
  ArrowRight,
  ArrowLeft,
  Activity,
} from "lucide-react";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/cn";
import { KnoxAPI } from "@/services/api";
import { useKnoxStore } from "@/store/useKnoxStore";
import type {
  ExplainResult,
  KnoxAction,
  TracePathResult,
  TracePathStep,
} from "@/types/knox";

export interface ActiveTraceHighlight {
  /** Node IDs visible along the highlighted path up to the current replay step. */
  nodeIds: string[];
  /** Currently focused head node ID for smooth pulsing / camera focus. */
  headNodeId: string | null;
  /** Directed edge pairs (source -> target) lit up so far, with provenance tag. */
  edges: { source: string; target: string; provenance?: string | null }[];
  /** Whether a trace highlight is currently dimming non-path nodes. */
  isActive: boolean;
}

interface LiveTraceOverlayProps {
  actions: KnoxAction[];
  selectedAction: KnoxAction | null;
  onSelectNode: (actionId: string) => void;
  onHighlightChange: (highlight: ActiveTraceHighlight) => void;
  /** Latest action arriving from background DB sync, if any. */
  liveEvent: KnoxAction | null;
  /** Shift upward to clear the bottom-right GraphMiniMap when visible. */
  offsetForMinimap?: boolean;
}

const EMPTY_HIGHLIGHT: ActiveTraceHighlight = {
  nodeIds: [],
  headNodeId: null,
  edges: [],
  isActive: false,
};

const selectClass =
  "h-7 flex-1 min-w-0 bg-background border border-border rounded-md px-2 text-2xs font-mono text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring";

export const LiveTraceOverlay: React.FC<LiveTraceOverlayProps> = ({
  actions,
  selectedAction,
  onSelectNode,
  onHighlightChange,
  liveEvent,
  offsetForMinimap = false,
}) => {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"path" | "explain">("path");

  // Path trace state
  const [fromId, setFromId] = useState<string>("");
  const [toId, setToId] = useState<string>("");
  const [traceResult, setTraceResult] = useState<TracePathResult | null>(null);
  const [traceLoading, setTraceLoading] = useState(false);
  const [traceError, setTraceError] = useState<string | null>(null);

  // Replay animation state
  const [stepIndex, setStepIndex] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState(false);

  // Explain state
  const [explainResult, setExplainResult] = useState<ExplainResult | null>(null);
  const [explainLoading, setExplainLoading] = useState(false);
  const [explainError, setExplainError] = useState<string | null>(null);

  const steps: TracePathStep[] = useMemo(
    () => traceResult?.chain ?? [],
    [traceResult]
  );

  // Pre-seed or re-sync From/To when actions load or project scope changes
  useEffect(() => {
    if (actions.length === 0) return;
    const validIds = new Set(actions.map((a) => a.id));
    const nextFrom =
      fromId && validIds.has(fromId)
        ? fromId
        : selectedAction && validIds.has(selectedAction.id)
          ? selectedAction.id
          : actions[0].id;
    if (nextFrom !== fromId) {
      setFromId(nextFrom);
    }
    if (!toId || !validIds.has(toId)) {
      const child = actions.find(
        (a) => a.parent_action_id && a.parent_action_id !== nextFrom
      );
      setToId(child ? child.id : (actions[1]?.id ?? actions[0].id));
    }
  }, [actions, selectedAction, fromId, toId]);

  // Push highlight state up to KnoxGraphCanvas
  useEffect(() => {
    if (!open || mode !== "path" || steps.length === 0) {
      if (liveEvent) {
        onHighlightChange({
          nodeIds: [liveEvent.id],
          headNodeId: liveEvent.id,
          edges: liveEvent.parent_action_id
            ? [{ source: liveEvent.parent_action_id, target: liveEvent.id, provenance: "LIVE" }]
            : [],
          isActive: false,
        });
      } else {
        onHighlightChange(EMPTY_HIGHLIGHT);
      }
      return;
    }

    const clamped = Math.min(Math.max(0, stepIndex), steps.length - 1);
    const activeSlice = steps.slice(0, clamped + 1);
    const nodeIds = activeSlice.map((s) => s.id);
    const edges = [];
    for (let i = 0; i < activeSlice.length - 1; i++) {
      edges.push({
        source: activeSlice[i].id,
        target: activeSlice[i + 1].id,
        provenance: activeSlice[i].provenance ?? undefined,
      });
    }

    onHighlightChange({
      nodeIds,
      headNodeId: activeSlice[activeSlice.length - 1]?.id ?? null,
      edges,
      isActive: true,
    });
  }, [open, mode, steps, stepIndex, liveEvent, onHighlightChange]);

  // Advance replay animation hop by hop
  useEffect(() => {
    if (!isPlaying || steps.length <= 1) return;
    if (stepIndex >= steps.length - 1) {
      setIsPlaying(false);
      return;
    }
    const timer = window.setTimeout(() => {
      setStepIndex((prev) => Math.min(prev + 1, steps.length - 1));
    }, 850);
    return () => window.clearTimeout(timer);
  }, [isPlaying, stepIndex, steps.length]);

  // Auto-explain when switching to Explain tab or selecting a node while open
  const runExplain = useCallback(async (targetId: string) => {
    if (!targetId) return;
    setExplainLoading(true);
    setExplainError(null);
    try {
      const res = await KnoxAPI.explainNode(targetId, 200);
      setExplainResult(res);
    } catch (err) {
      setExplainError(err instanceof Error ? err.message : String(err));
      setExplainResult(null);
    } finally {
      setExplainLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open && mode === "explain" && selectedAction?.id) {
      void runExplain(selectedAction.id);
    }
  }, [open, mode, selectedAction?.id, runExplain]);

  const handleTrace = useCallback(async () => {
    if (!fromId || !toId) return;
    setTraceLoading(true);
    setTraceError(null);
    setIsPlaying(false);
    try {
      const res = await KnoxAPI.tracePath(fromId, toId, 10, 200);
      setTraceResult(res);
      setStepIndex(0);
      if ((res.chain?.length ?? 0) > 1) {
        setIsPlaying(true);
      }
    } catch (err) {
      setTraceError(err instanceof Error ? err.message : String(err));
      setTraceResult(null);
    } finally {
      setTraceLoading(false);
    }
  }, [fromId, toId]);

  const handleClose = () => {
    setIsPlaying(false);
    setOpen(false);
    onHighlightChange(EMPTY_HIGHLIGHT);
  };

  const { chatTraceRequest, clearChatTraceRequest, setTraceHighlight, clearTraceHighlight } =
    useKnoxStore();
  const [chatStepIdx, setChatStepIdx] = useState(0);
  const [chatPlaying, setChatPlaying] = useState(false);

  const applyChatStep = useCallback(
    (idx: number) => {
      if (!chatTraceRequest || chatTraceRequest.steps.length === 0) return;
      const clamped = Math.min(Math.max(0, idx), chatTraceRequest.steps.length - 1);
      const slice = chatTraceRequest.steps.slice(0, clamped + 1);
      const nodeIds = Array.from(new Set(slice.flatMap((s) => s.nodes_added)));
      const stepEdges = slice.flatMap((s) => s.edges_added);
      const edgeSource = stepEdges.length > 0 ? stepEdges : chatTraceRequest.edges;
      setTraceHighlight({
        nodeIds,
        headNodeId: nodeIds[nodeIds.length - 1] ?? null,
        edges: edgeSource.map((e) => ({
          source: e.from_id,
          target: e.to_id,
          provenance: e.provenance ?? undefined,
          edgeType: e.edge_type,
          category: e.category,
        })),
        isActive: true,
      });
      setChatStepIdx(clamped);
    },
    [chatTraceRequest, setTraceHighlight]
  );

  useEffect(() => {
    if (!chatTraceRequest || chatTraceRequest.steps.length === 0) {
      setChatPlaying(false);
      return;
    }
    setChatStepIdx(chatTraceRequest.autoPlay ? 0 : chatTraceRequest.steps.length - 1);
    setChatPlaying(chatTraceRequest.autoPlay && chatTraceRequest.steps.length > 1);
  }, [chatTraceRequest]);

  useEffect(() => {
    if (!chatPlaying || !chatTraceRequest) return;
    if (chatStepIdx >= chatTraceRequest.steps.length - 1) {
      setChatPlaying(false);
      return;
    }
    const timer = window.setTimeout(() => {
      applyChatStep(chatStepIdx + 1);
    }, 850);
    return () => window.clearTimeout(timer);
  }, [chatPlaying, chatStepIdx, chatTraceRequest, applyChatStep]);

  if (!open) {
    return (
      <div
        className={cn(
          "absolute right-3 z-30 flex items-center gap-2 transition-[bottom] duration-150",
          offsetForMinimap ? "bottom-[138px]" : "bottom-3"
        )}
      >
        {chatTraceRequest && chatTraceRequest.steps.length > 0 && (
          <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-card/95 border border-success/50 text-2xs font-mono shadow-md backdrop-blur-sm">
            <Route className="size-3 text-success shrink-0" />
            <span className="text-foreground">
              Chat Trace {chatStepIdx + 1}/{chatTraceRequest.steps.length}
            </span>
            <button
              type="button"
              onClick={() => {
                setChatPlaying(false);
                applyChatStep(chatStepIdx - 1);
              }}
              className="p-0.5 rounded hover:bg-muted"
              aria-label="Previous chat trace hop"
            >
              <ChevronLeft className="size-3" />
            </button>
            <button
              type="button"
              onClick={() => {
                if (chatStepIdx >= chatTraceRequest.steps.length - 1) {
                  applyChatStep(0);
                  setChatPlaying(true);
                } else {
                  setChatPlaying((p) => !p);
                }
              }}
              className="p-0.5 rounded hover:bg-muted"
              aria-label={chatPlaying ? "Pause chat trace" : "Play chat trace"}
            >
              {chatPlaying ? <Pause className="size-3" /> : <Play className="size-3" />}
            </button>
            <button
              type="button"
              onClick={() => {
                setChatPlaying(false);
                applyChatStep(chatStepIdx + 1);
              }}
              className="p-0.5 rounded hover:bg-muted"
              aria-label="Next chat trace hop"
            >
              <ChevronRight className="size-3" />
            </button>
            <button
              type="button"
              onClick={() => {
                setChatPlaying(false);
                clearChatTraceRequest();
                clearTraceHighlight();
              }}
              className="p-0.5 rounded hover:bg-muted text-muted-foreground hover:text-foreground"
              aria-label="Clear chat trace"
            >
              <X className="size-3" />
            </button>
          </div>
        )}
        {liveEvent && (
          <button
            type="button"
            onClick={() => {
              onSelectNode(liveEvent.id);
              setMode("explain");
              setOpen(true);
            }}
            className="flex items-center gap-2 px-2.5 py-1.5 rounded-md bg-card/95 border border-success/60 text-2xs font-mono text-success shadow-md backdrop-blur-sm max-w-[260px] truncate hover:bg-card transition-colors"
            title={liveEvent.summary}
          >
            <Activity className="size-3 shrink-0 animate-pulse" />
            <span className="truncate">
              Live: {liveEvent.action_type} — {liveEvent.summary}
            </span>
          </button>
        )}
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setOpen(true)}
          className="bg-card/95 backdrop-blur-sm shadow-sm gap-1.5"
          title="Trace causal paths and explain nodes live on the graph"
        >
          <Route className="size-3.5 text-success" />
          <span>Trace &amp; Explain</span>
        </Button>
      </div>
    );
  }

  return (
    <div
      className={cn(
        "absolute right-3 z-30 w-[min(420px,calc(100%-24px))] rounded-lg bg-card/95 border border-border shadow-xl backdrop-blur-md overflow-hidden transition-[bottom] duration-150",
        offsetForMinimap ? "bottom-[138px]" : "bottom-3"
      )}
    >
      {/* Header */}
      <div className="flex items-center justify-between px-3 py-2 border-b border-border bg-background/60">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setMode("path")}
            className={cn(
              "flex items-center gap-1.5 px-2 py-1 rounded text-2xs font-medium transition-colors",
              mode === "path"
                ? "bg-success/15 text-success border border-success/40"
                : "text-muted-foreground hover:text-foreground"
            )}
          >
            <Route className="size-3" />
            Path Replay
          </button>
          <button
            type="button"
            onClick={() => setMode("explain")}
            className={cn(
              "flex items-center gap-1.5 px-2 py-1 rounded text-2xs font-medium transition-colors",
              mode === "explain"
                ? "bg-primary/15 text-primary border border-primary/40"
                : "text-muted-foreground hover:text-foreground"
            )}
          >
            <Sparkles className="size-3" />
            Explain Node
          </button>
        </div>
        <button
          type="button"
          onClick={handleClose}
          className="p-1 rounded text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
          aria-label="Close trace panel"
        >
          <X className="size-3.5" />
        </button>
      </div>

      {/* Body */}
      <div className="p-3 space-y-2.5 max-h-[290px] overflow-y-auto">
        {mode === "path" ? (
          <>
            <div className="flex items-center gap-1.5">
              <span className="text-3xs font-mono text-muted-foreground w-9 shrink-0">
                FROM
              </span>
              <select
                value={fromId}
                onChange={(e) => setFromId(e.target.value)}
                className={selectClass}
              >
                {actions.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.action_type}: {a.summary.slice(0, 42)} ({a.id.slice(0, 10)})
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="text-3xs font-mono text-muted-foreground w-9 shrink-0">
                TO
              </span>
              <select
                value={toId}
                onChange={(e) => setToId(e.target.value)}
                className={selectClass}
              >
                {actions.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.action_type}: {a.summary.slice(0, 42)} ({a.id.slice(0, 10)})
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                variant="primary"
                size="sm"
                onClick={handleTrace}
                disabled={traceLoading || !fromId || !toId}
                className="flex-1 gap-1.5"
              >
                <Play className="size-3" />
                {traceLoading ? "Tracing…" : "Trace Path"}
              </Button>
              {selectedAction && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setToId(selectedAction.id)}
                  title="Set TO to currently selected node"
                >
                  Use Selected
                </Button>
              )}
              {traceResult && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setTraceResult(null);
                    setIsPlaying(false);
                    onHighlightChange(EMPTY_HIGHLIGHT);
                  }}
                  title="Clear highlight"
                >
                  Clear
                </Button>
              )}
            </div>

            {traceError && (
              <p className="text-2xs font-mono text-danger">{traceError}</p>
            )}

            {traceResult && steps.length > 0 && (
              <div className="space-y-2 pt-1 border-t border-border">
                <div className="flex items-center justify-between">
                  <span className="text-3xs font-mono text-success">
                    {Math.max(0, steps.length - 1)}{" "}
                    {steps.length - 1 === 1 ? "hop" : "hops"} · step{" "}
                    {Math.min(stepIndex + 1, steps.length)}/{steps.length}
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setIsPlaying(false);
                        setStepIndex((p) => Math.max(0, p - 1));
                      }}
                      className="p-1 rounded border border-border hover:bg-muted"
                      aria-label="Previous hop"
                    >
                      <ChevronLeft className="size-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (stepIndex >= steps.length - 1) {
                          setStepIndex(0);
                          setIsPlaying(true);
                        } else {
                          setIsPlaying((p) => !p);
                        }
                      }}
                      className="p-1 rounded border border-border hover:bg-muted"
                      aria-label={isPlaying ? "Pause replay" : "Play replay"}
                    >
                      {isPlaying ? (
                        <Pause className="size-3" />
                      ) : (
                        <Play className="size-3" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setStepIndex(0);
                        setIsPlaying(true);
                      }}
                      className="p-1 rounded border border-border hover:bg-muted"
                      aria-label="Replay from start"
                    >
                      <RotateCcw className="size-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setIsPlaying(false);
                        setStepIndex((p) => Math.min(steps.length - 1, p + 1));
                      }}
                      className="p-1 rounded border border-border hover:bg-muted"
                      aria-label="Next hop"
                    >
                      <ChevronRight className="size-3" />
                    </button>
                  </div>
                </div>

                <div className="space-y-1">
                  {steps.map((step, idx) => {
                    const reached = idx <= stepIndex;
                    const current = idx === stepIndex;
                    return (
                      <button
                        key={step.id}
                        type="button"
                        onClick={() => {
                          setIsPlaying(false);
                          setStepIndex(idx);
                          onSelectNode(step.id);
                        }}
                        className={cn(
                          "w-full text-left px-2 py-1 rounded border text-2xs font-mono transition-all",
                          current
                            ? "border-success bg-success/10 text-foreground"
                            : reached
                              ? "border-border bg-background/70 text-foreground"
                              : "border-transparent opacity-45 text-muted-foreground"
                        )}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate">
                            {idx + 1}. <strong>{step.action_type}</strong> —{" "}
                            {step.summary}
                          </span>
                        </div>
                        {step.edge_type && (
                          <div className="text-3xs text-success mt-0.5">
                            --{step.edge_type} [{step.provenance ?? "EXTRACTED"}]--&gt;
                          </div>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {traceResult && steps.length === 0 && (
              <p className="text-2xs font-mono text-muted-foreground pt-1 border-t border-border">
                {traceResult.markdown || "No causal path found between those nodes."}
              </p>
            )}
          </>
        ) : (
          <div className="space-y-2">
            {!selectedAction ? (
              <p className="text-2xs text-muted-foreground">
                Click any node on the graph canvas to explain its metadata, degree, and provenance-tagged connections.
              </p>
            ) : explainLoading ? (
              <p className="text-2xs font-mono text-muted-foreground">
                Explaining {selectedAction.id.slice(0, 12)}…
              </p>
            ) : explainError ? (
              <p className="text-2xs font-mono text-danger">{explainError}</p>
            ) : explainResult ? (
              <>
                <div className="p-2 rounded border border-border bg-background/60 space-y-0.5 font-mono">
                  <div className="text-2xs font-semibold text-foreground truncate">
                    {explainResult.action_type}: {explainResult.summary}
                  </div>
                  <div className="text-3xs text-muted-foreground">
                    Degree: {explainResult.degree} ({explainResult.outgoing_count} out,{" "}
                    {explainResult.incoming_count} in) · {explainResult.actor}
                  </div>
                  {explainResult.source && (
                    <div className="text-3xs text-muted-foreground truncate">
                      Source: {explainResult.source}
                    </div>
                  )}
                </div>

                {explainResult.connections.length === 0 ? (
                  <p className="text-2xs text-muted-foreground font-mono">
                    No direct causal edges recorded for this node.
                  </p>
                ) : (
                  <div className="space-y-1">
                    {explainResult.connections.map((conn, idx) => (
                      <button
                        key={`${conn.direction}-${conn.target_id}-${idx}`}
                        type="button"
                        onClick={() => onSelectNode(conn.target_id)}
                        className="w-full flex items-center gap-1.5 px-2 py-1 rounded border border-border/70 bg-background/40 hover:bg-muted text-left text-2xs font-mono transition-colors"
                      >
                        {conn.direction === "out" ? (
                          <ArrowRight className="size-3 text-success shrink-0" />
                        ) : (
                          <ArrowLeft className="size-3 text-primary shrink-0" />
                        )}
                        <span className="truncate flex-1">
                          {conn.summary || conn.target_id}
                        </span>
                        <span className="text-3xs text-muted-foreground shrink-0">
                          [{conn.edge_type}] [{conn.provenance}]
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
};
