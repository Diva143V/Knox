import React from "react";
import type { TourStepDef } from "@/types/tour";
import {
  Activity,
  ArrowRight,
  Bug,
  Check,
  CheckCircle2,
  Compass,
  Copy,
  Cpu,
  FileCode,
  FileInput,
  FolderGit2,
  Network,
  Orbit,
  Scale,
  Search,
  ShieldCheck,
  Zap,
} from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { CodeBlock } from "@/components/ui/CodeBlock";
import { MCP_SAMPLE_SNIPPET } from "./tourSteps";

export type TourVisualCardProps = {
  step: TourStepDef;
  copiedSnippet: boolean;
  onCopyMcp: () => void;
  onExploreGraph: () => void;
  onIngestTranscript: () => void;
  onSetupWorkspace: () => void;
};

export function TourVisualCard({
  step,
  copiedSnippet,
  onCopyMcp,
  onExploreGraph,
  onIngestTranscript,
  onSetupWorkspace,
}: TourVisualCardProps): React.ReactElement | null {
  const handleCopyMcp = onCopyMcp;
  const handleActionExploreGraph = onExploreGraph;
  const handleActionIngestTranscript = onIngestTranscript;
  const handleActionSetupWorkspace = onSetupWorkspace;

  switch (step.visual.type) {
      case "welcome-concept":
        return (
          <div data-ui="tour-diagram" className="h-full flex flex-col justify-center items-center p-6 bg-card rounded-[var(--radius-card)] border border-border relative overflow-hidden">
            <div className="relative flex items-center justify-center gap-6 my-auto">
              <div className="flex flex-col items-center gap-1.5">
                <div className="size-11 rounded-full border border-border bg-raised/50 flex items-center justify-center">
                  <Cpu className="size-4 text-foreground" />
                </div>
                <span className="text-3xs font-mono text-muted-foreground">AI agent</span>
              </div>

              <div className="w-12 h-px bg-border relative">
                <span className="absolute -top-3 left-1/2 -translate-x-1/2 text-3xs font-mono text-muted-foreground">
                  memory
                </span>
              </div>

              <div className="flex flex-col items-center gap-1.5">
                <div className="size-12 rounded-full border border-primary/50 bg-raised/50 flex items-center justify-center">
                  <Scale className="size-5 text-primary" />
                </div>
                <span className="text-3xs font-mono text-primary font-medium">ADR decision</span>
              </div>

              <div className="w-12 h-px bg-border relative">
                <span className="absolute -top-3 left-1/2 -translate-x-1/2 text-3xs font-mono text-muted-foreground">
                  shapes
                </span>
              </div>

              <div className="flex flex-col items-center gap-1.5">
                <div className="size-11 rounded-full border border-border bg-raised/50 flex items-center justify-center">
                  <FileCode className="size-4 text-foreground" />
                </div>
                <span className="text-3xs font-mono text-muted-foreground">Source files</span>
              </div>
            </div>

            <div className="mt-4 px-3 py-1 rounded-[var(--radius-control)] bg-muted/40 border border-border text-3xs font-mono text-muted-foreground text-center">
              Deterministic memory bridge · 0% context drift · 100% provenance
            </div>
          </div>
        );

      case "dashboard-kpi":
        return (
          <div className="h-full flex flex-col justify-center p-5 bg-card/60 rounded-xl border border-border space-y-3">
            <span className="text-overline text-muted-foreground">Live Telemetry Preview</span>
            <div className="grid grid-cols-2 gap-2.5">
              <div className="p-3 rounded-lg border border-border bg-background/80 space-y-1">
                <div className="flex items-center justify-between text-muted-foreground text-2xs">
                  <span>Total Actions</span>
                  <Activity className="size-3 text-primary" />
                </div>
                <div className="text-xl font-bold font-mono text-foreground">132</div>
                <div className="text-3xs text-success font-mono">+18 in active session</div>
              </div>

              <div className="p-3 rounded-lg border border-border bg-background/80 space-y-1">
                <div className="flex items-center justify-between text-muted-foreground text-2xs">
                  <span>Active Decisions</span>
                  <Scale className="size-3 text-warning" />
                </div>
                <div className="text-xl font-bold font-mono text-warning">28</div>
                <div className="text-3xs text-muted-foreground font-mono">100% current</div>
              </div>

              <div className="p-3 rounded-lg border border-border bg-background/80 space-y-1">
                <div className="flex items-center justify-between text-muted-foreground text-2xs">
                  <span>Causal Edges</span>
                  <Network className="size-3 text-plan" />
                </div>
                <div className="text-xl font-bold font-mono text-foreground">246</div>
                <div className="text-3xs text-muted-foreground font-mono">DAG provenance</div>
              </div>

              <div className="p-3 rounded-lg border border-border bg-background/80 space-y-1">
                <div className="flex items-center justify-between text-muted-foreground text-2xs">
                  <span>Stale Conflicts</span>
                  <ShieldCheck className="size-3 text-success" />
                </div>
                <div className="text-xl font-bold font-mono text-success">0</div>
                <div className="text-3xs text-success font-mono">Architecture aligned</div>
              </div>
            </div>
          </div>
        );

      case "graph-cosmos":
        return (
          <div className="h-full flex flex-col justify-center items-center p-6 bg-card from-card via-background to-card rounded-xl border border-border relative overflow-hidden">
            <div className="flex items-center justify-center gap-5 my-auto">
              <div className="size-16 rounded-full border-2 border-warning/80 bg-warning/20 shadow-[0_0_25px_rgba(245,158,11,0.4)] flex flex-col items-center justify-center text-center ">
                <Scale className="size-5 text-warning" />
                <span className="text-3xs font-mono font-bold text-warning">ADR</span>
              </div>
              <div className="size-14 rounded-full border-2 border-emerald-400/80 bg-emerald-500/20 shadow-[0_0_20px_rgba(16,185,129,0.35)] flex flex-col items-center justify-center text-center">
                <Zap className="size-5 text-emerald-300" />
                <span className="text-3xs font-mono font-bold text-emerald-300">Write</span>
              </div>
              <div className="size-14 rounded-full border-2 border-cyan-400/80 bg-cyan-500/20 shadow-[0_0_20px_rgba(6,182,212,0.35)] flex flex-col items-center justify-center text-center">
                <Compass className="size-5 text-cyan-300" />
                <span className="text-3xs font-mono font-bold text-cyan-300">Plan</span>
              </div>
              <div className="size-12 rounded-full border-2 border-rose-400/80 bg-rose-500/20 shadow-[0_0_18px_rgba(239,68,68,0.35)] flex flex-col items-center justify-center text-center">
                <Bug className="size-4 text-rose-300" />
                <span className="text-3xs font-mono font-bold text-rose-300">Debug</span>
              </div>
            </div>
            <div className="flex items-center gap-2 mt-4">
              <Badge variant="plan" className="text-2xs font-mono">
                Cosmos Orb Mode
              </Badge>
              <Badge variant="warning" className="text-2xs font-mono">
                Live D3 Physics Active
              </Badge>
            </div>
          </div>
        );

      case "query-search":
        return (
          <div className="h-full flex flex-col justify-center p-5 bg-card/60 rounded-xl border border-border space-y-3">
            <span className="text-overline text-muted-foreground">FTS5 Search Bar Preview</span>
            <div className="p-2.5 rounded-lg border border-primary/50 bg-background/90 flex items-center gap-2 shadow-xs">
              <Search className="size-4 text-primary" />
              <span className="font-mono text-xs text-foreground font-medium">
                sqlite migration force simulation
              </span>
            </div>

            <div className="space-y-1.5">
              <span className="text-overline text-muted-foreground">Active Facet Filters</span>
              <div className="flex flex-wrap gap-1.5 font-mono text-2xs">
                <span className="px-2 py-0.5 rounded-sm bg-primary/15 text-primary border border-primary/30">
                  actor: antigravity
                </span>
                <span className="px-2 py-0.5 rounded-sm bg-warning/15 text-warning border border-warning/30">
                  type: decide
                </span>
                <span className="px-2 py-0.5 rounded-sm bg-muted text-muted-foreground border border-border">
                  current: true
                </span>
              </div>
            </div>

            <div className="p-2.5 rounded-md border border-border-subtle bg-muted/40 font-mono text-2xs text-foreground/80 space-y-1">
              <div className="flex items-center justify-between text-muted-foreground">
                <span className="text-primary font-semibold">act-042 [decide]</span>
                <span>2 mins ago</span>
              </div>
              <div className="truncate">Use D3 force simulation for Cosmos knowledge graph</div>
            </div>
          </div>
        );

      case "ingest-dropzone":
        return (
          <div className="h-full flex flex-col justify-center items-center p-6 border-2 border-dashed border-primary/40 rounded-xl bg-primary/5 text-center space-y-3">
            <div className="size-12 rounded-full bg-primary/15 border border-primary/30 flex items-center justify-center text-primary">
              <FileInput className="size-6" />
            </div>
            <div>
              <p className="text-xs font-semibold text-foreground">
                Drag & Drop Conversation Transcripts
              </p>
              <p className="text-2xs text-muted-foreground font-mono mt-0.5">
                Supports Antigravity transcript.jsonl, Cursor, Claude
              </p>
            </div>
            <div className="flex items-center gap-2 pt-1">
              <span className="px-2 py-0.5 rounded-sm bg-card border border-border text-2xs font-mono text-muted-foreground">
                .jsonl
              </span>
              <span className="px-2 py-0.5 rounded-sm bg-card border border-border text-2xs font-mono text-muted-foreground">
                .json
              </span>
              <span className="px-2 py-0.5 rounded-sm bg-card border border-border text-2xs font-mono text-muted-foreground">
                Auto-Parsed
              </span>
            </div>
          </div>
        );

      case "scanner-diff":
        return (
          <div className="h-full flex flex-col justify-center p-5 bg-card/60 rounded-xl border border-border space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-overline text-muted-foreground">Git Staged Inspector</span>
              <Badge variant="success" className="text-2xs font-mono">
                PASSING
              </Badge>
            </div>

            <div className="space-y-2 font-mono text-2xs">
              <div className="p-2.5 rounded-md border border-border bg-background space-y-1">
                <div className="flex items-center justify-between text-foreground font-semibold">
                  <span>src/mcp/format.rs</span>
                  <span className="text-success">+142 -18</span>
                </div>
                <p className="text-muted-foreground text-3xs">
                  Implements token-compact Markdown digest engine
                </p>
              </div>

              <div className="p-2.5 rounded-md border border-border bg-background space-y-1">
                <div className="flex items-center justify-between text-foreground font-semibold">
                  <span>ui/src/hooks/useLivePhysics.ts</span>
                  <span className="text-success">+210 -0</span>
                </div>
                <p className="text-muted-foreground text-3xs">
                  Complies with ADR-003: Continuous D3 force simulation
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 text-2xs text-success font-mono pt-1">
              <ShieldCheck className="size-3.5" />
              <span>0 architectural violations detected across staged diffs</span>
            </div>
          </div>
        );

      case "mcp-bridge":
        return (
          <div className="h-full flex flex-col justify-center p-4 bg-card/60 rounded-xl border border-border space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-overline text-muted-foreground">MCP Stdio Configuration</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-6 text-2xs font-mono"
                onClick={handleCopyMcp}
              >
                {copiedSnippet ? (
                  <>
                    <Check className="size-3 text-success mr-1" />
                    <span>Copied!</span>
                  </>
                ) : (
                  <>
                    <Copy className="size-3 mr-1" />
                    <span>Copy JSON</span>
                  </>
                )}
              </Button>
            </div>

            <CodeBlock code={MCP_SAMPLE_SNIPPET} language="json" />

            <div className="flex items-center justify-between text-3xs font-mono text-muted-foreground pt-1">
              <span>14 Registered Tools</span>
              <span>Native Resources & Prompts</span>
            </div>
          </div>
        );

      case "workspace-shortcuts":
        return (
          <div className="h-full flex flex-col justify-center p-5 bg-card/60 rounded-xl border border-border space-y-3">
            <span className="text-overline text-muted-foreground">Power-User Keyboard Shortcuts</span>
            <div className="space-y-2 font-mono text-xs">
              <div className="flex items-center justify-between p-2 rounded-md bg-background border border-border">
                <span className="text-muted-foreground font-sans text-2xs">Universal Command Palette</span>
                <kbd className="px-1.5 py-0.5 rounded-sm bg-card border border-border text-primary font-bold text-2xs">
                  Ctrl + K
                </kbd>
              </div>

              <div className="flex items-center justify-between p-2 rounded-md bg-background border border-border">
                <span className="text-muted-foreground font-sans text-2xs">Jump to Knowledge Graph</span>
                <kbd className="px-1.5 py-0.5 rounded-sm bg-card border border-border text-foreground text-2xs">
                  G then G
                </kbd>
              </div>

              <div className="flex items-center justify-between p-2 rounded-md bg-background border border-border">
                <span className="text-muted-foreground font-sans text-2xs">Jump to Query Search</span>
                <kbd className="px-1.5 py-0.5 rounded-sm bg-card border border-border text-foreground text-2xs">
                  G then Q
                </kbd>
              </div>

              <div className="flex items-center justify-between p-2 rounded-md bg-background border border-border">
                <span className="text-muted-foreground font-sans text-2xs">Jump to MCP Server View</span>
                <kbd className="px-1.5 py-0.5 rounded-sm bg-card border border-border text-foreground text-2xs">
                  G then M
                </kbd>
              </div>
            </div>
          </div>
        );

      case "ready-completion":
        return (
          <div className="h-full flex flex-col justify-center p-5 bg-card from-primary/10 via-card to-background rounded-xl border border-primary/30 space-y-3 text-center">
            <div className="size-14 rounded-full bg-primary/20 border-2 border-primary/60 text-primary mx-auto flex items-center justify-center shadow-[0_0_20px_rgba(16,185,129,0.35)]">
              <CheckCircle2 className="size-8" />
            </div>

            <div>
              <h4 className="text-sm font-bold text-foreground font-mono">
                Knox Engine Active
              </h4>
              <p className="text-2xs text-muted-foreground mt-0.5">
                Select your starting action below to dive right in
              </p>
            </div>

            <div className="space-y-1.5 pt-1">
              <Button
                type="button"
                variant="primary"
                className="w-full justify-between h-9 text-xs font-semibold"
                onClick={handleActionExploreGraph}
              >
                <span className="flex items-center gap-2">
                  <Orbit className="size-4" />
                  <span>Explore Knowledge Graph Canvas</span>
                </span>
                <ArrowRight className="size-3.5" />
              </Button>

              <Button
                type="button"
                variant="outline"
                className="w-full justify-between h-8 text-xs font-medium"
                onClick={handleActionIngestTranscript}
              >
                <span className="flex items-center gap-2">
                  <FileInput className="size-3.5 text-plan" />
                  <span>Ingest Past Transcript Logs</span>
                </span>
                <ArrowRight className="size-3.5" />
              </Button>

              <Button
                type="button"
                variant="ghost"
                className="w-full justify-between h-8 text-xs font-medium"
                onClick={handleActionSetupWorkspace}
              >
                <span className="flex items-center gap-2">
                  <FolderGit2 className="size-3.5 text-warning" />
                  <span>Configure Workspace Database</span>
                </span>
                <ArrowRight className="size-3.5" />
              </Button>
            </div>
          </div>
        );

    default:
      return null;
  }
}
