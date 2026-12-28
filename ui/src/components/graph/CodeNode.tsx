import { memo } from "react";
import { Handle, Position } from "@xyflow/react";
import { cn } from "@/lib/cn";
import type { TimelineDiffState } from "./KnoxGraphCanvas/graphAtlasEffects";

export type ProvenanceTag = "EXTRACTED" | "INFERRED";

export interface CodeNodeData {
  label: string;
  filePath: string;
  kind: "file" | "symbol";
  subsystem?: string;
  provenance: ProvenanceTag;
  closedAt?: string | null;
  isPinned?: boolean;
  isHoverHot?: boolean;
  isAtlasDimmed?: boolean;
  diffState?: TimelineDiffState | null;
}

export const CodeNode = memo<{ data: CodeNodeData }>(function CodeNode({ data }) {
  const isClosed = Boolean(data.closedAt);
  const badgeClasses =
    data.provenance === "EXTRACTED"
      ? "bg-success/15 text-success border-success/40"
      : "bg-warning/15 text-warning border-warning/40";
  const isActive = Boolean(data.isPinned || data.isHoverHot);

  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={`${data.kind}: ${data.label} (${data.provenance})`}
      aria-pressed={Boolean(data.isPinned)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          e.stopPropagation();
          e.currentTarget.click();
        }
      }}
      className={cn(
        "relative rounded-lg border px-3 py-2 text-xs shadow-sm cursor-pointer transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
        isClosed
          ? "opacity-35 border-dashed border-border bg-card/60"
          : "border-primary/40 bg-card",
        isActive && "border-warning knox-atlas-focus-ring-code",
        !isActive && data.diffState === "baseline" && "knox-diff-baseline",
        !isActive && data.diffState === "new" && "knox-diff-new"
      )}
    >
      <Handle
        type="target"
        position={Position.Top}
        className="!size-2 !bg-primary/80 !border !border-background"
      />
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono font-semibold text-primary truncate max-w-[180px]">
          {data.label}
        </span>
        <span className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${badgeClasses}`}>
          {data.provenance}
        </span>
      </div>
      <div className="mt-1 text-[10px] text-muted-foreground truncate max-w-[220px]">
        {data.filePath}
      </div>
      {data.subsystem && (
        <div className="mt-1 text-[10px] text-plan">
          cluster: {data.subsystem}
        </div>
      )}
      {isClosed && (
        <div className="mt-1 text-[10px] text-danger">
          closed {data.closedAt}
        </div>
      )}
      <Handle
        type="source"
        position={Position.Bottom}
        className="!size-2 !bg-primary/80 !border !border-background"
      />
    </div>
  );
});

CodeNode.displayName = "CodeNode";
