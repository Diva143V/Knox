import React, { useState } from "react";
import { ChevronDown, ChevronRight, GitBranch, Play, Route } from "lucide-react";
import { cn } from "@/lib/cn";
import type { HopEdge, ReasoningStepDto } from "@/types/knox";

interface HopTraceViewProps {
  steps: ReasoningStepDto[];
  edges: HopEdge[];
  hopsExecuted?: number;
  strategy?: string;
  stoppedReason?: string;
  live?: boolean;
  onShowOnGraph?: (steps: ReasoningStepDto[], edges: HopEdge[], autoPlay: boolean) => void;
  onNodeClick?: (actionId: string) => void;
}

const CATEGORY_BADGE: Record<string, string> = {
  causal: "bg-success/15 text-success border-success/40",
  contradiction: "bg-danger/15 text-danger border-danger/40",
  bridge: "bg-primary/15 text-primary border-primary/40",
  code: "bg-warning/15 text-warning border-warning/40",
  associative: "bg-muted text-muted-foreground border-border",
};

export const HopTraceView: React.FC<HopTraceViewProps> = ({
  steps,
  edges,
  hopsExecuted,
  strategy,
  stoppedReason,
  live = false,
  onShowOnGraph,
  onNodeClick,
}) => {
  const [expanded, setExpanded] = useState(live);

  if (steps.length === 0) return null;

  const hopCount = hopsExecuted ?? steps.filter((s) => s.hop > 0).length;
  const totalNodes = new Set(steps.flatMap((s) => s.nodes_added)).size;

  const handleStepHighlight = (idx: number) => {
    if (!onShowOnGraph) return;
    const sliceSteps = steps.slice(0, idx + 1);
    const sliceEdges = sliceSteps.flatMap((s) => s.edges_added);
    onShowOnGraph(sliceSteps, sliceEdges.length > 0 ? sliceEdges : edges, false);
  };

  return (
    <div className="mt-2 rounded border border-border bg-card/60 text-2xs">
      <div className="flex items-center justify-between gap-1 px-2 py-1">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex items-center gap-1 text-left font-mono text-foreground hover:text-primary min-w-0"
          aria-expanded={expanded}
        >
          {expanded ? (
            <ChevronDown className="size-3 shrink-0" aria-hidden />
          ) : (
            <ChevronRight className="size-3 shrink-0" aria-hidden />
          )}
          <Route className={cn("size-3 shrink-0 text-success", live && "animate-pulse")} aria-hidden />
          <span className="truncate">
            {live ? "Reasoning…" : `${hopCount} ${hopCount === 1 ? "hop" : "hops"}`}
            {totalNodes > 0 ? ` · ${totalNodes} nodes` : ""}
            {edges.length > 0 ? ` · ${edges.length} edges` : ""}
          </span>
        </button>

        {!live && onShowOnGraph && (totalNodes > 0 || edges.length > 0) && (
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => onShowOnGraph(steps, edges, false)}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-border bg-background hover:border-primary text-3xs font-mono"
              title="Highlight reasoning hops on graph"
            >
              <GitBranch className="size-2.5" aria-hidden />
              Graph
            </button>
            <button
              type="button"
              onClick={() => onShowOnGraph(steps, edges, true)}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-success/40 bg-success/10 hover:bg-success/20 text-success text-3xs font-mono"
              title="Replay hops step by step on graph"
            >
              <Play className="size-2.5" aria-hidden />
              Replay
            </button>
          </div>
        )}
      </div>

      {expanded && (
        <div className="border-t border-border/70 px-2 py-1.5 space-y-1.5">
          {(strategy || stoppedReason) && (
            <div className="text-3xs font-mono text-muted-foreground flex items-center gap-2 flex-wrap">
              {strategy && <span>mode: {strategy}</span>}
              {stoppedReason && <span>stopped: {stoppedReason}</span>}
            </div>
          )}

          {steps.map((step, idx) => (
            <div
              key={`${step.hop}-${step.tool}-${idx}`}
              className="rounded border border-border/60 bg-background/70 px-2 py-1 space-y-1"
            >
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => handleStepHighlight(idx)}
                  className="font-mono text-3xs font-semibold text-foreground hover:text-primary text-left truncate"
                  title="Highlight graph up to this hop"
                >
                  hop {step.hop} · {step.tool}
                </button>
                <span className="text-3xs font-mono text-muted-foreground shrink-0">
                  {step.latency_ms}ms
                </span>
              </div>

              {step.thought && (
                <p className="text-3xs text-muted-foreground leading-snug">{step.thought}</p>
              )}
              <p className="text-3xs font-mono text-foreground">{step.summary}</p>

              {step.nodes_added.length > 0 && onNodeClick && (
                <div className="flex flex-wrap gap-1">
                  {step.nodes_added.slice(0, 6).map((nid) => (
                    <button
                      key={nid}
                      type="button"
                      onClick={() => onNodeClick(nid)}
                      className="px-1 py-0.5 rounded border border-border bg-card hover:border-primary font-mono text-3xs"
                    >
                      {nid.slice(0, 10)}
                    </button>
                  ))}
                  {step.nodes_added.length > 6 && (
                    <span className="text-3xs font-mono text-muted-foreground self-center">
                      +{step.nodes_added.length - 6} more
                    </span>
                  )}
                </div>
              )}

              {step.edges_added.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {step.edges_added.slice(0, 6).map((edge, eidx) => (
                    <span
                      key={`${edge.from_id}-${edge.to_id}-${edge.edge_type}-${eidx}`}
                      className={cn(
                        "px-1 py-0.5 rounded border font-mono text-3xs",
                        CATEGORY_BADGE[edge.category] ?? CATEGORY_BADGE.associative
                      )}
                      title={`${edge.from_id} --${edge.edge_type}--> ${edge.to_id}`}
                    >
                      {edge.edge_type}
                      {edge.provenance ? ` [${edge.provenance}]` : ""}
                    </span>
                  ))}
                  {step.edges_added.length > 6 && (
                    <span className="text-3xs font-mono text-muted-foreground self-center">
                      +{step.edges_added.length - 6} more
                    </span>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
