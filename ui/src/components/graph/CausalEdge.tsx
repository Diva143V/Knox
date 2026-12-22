import { memo } from "react";
import {
  BaseEdge,
  EdgeLabelRenderer,
  getSmoothStepPath,
  type EdgeProps,
} from "@xyflow/react";

/** Token-aligned edge colors (Achromatic Ledger / Data Terminal). */
const RELATION_STYLE: Record<
  string,
  { stroke: string; dashed?: boolean; label: string }
> = {
  follows: { stroke: "var(--primary)", label: "follows" },
  caused: { stroke: "var(--primary)", label: "follows" },
  supersedes: { stroke: "var(--warning)", dashed: true, label: "supersedes" },
  superseded_by: { stroke: "var(--warning)", dashed: true, label: "supersedes" },
  targets: { stroke: "var(--muted-foreground)", label: "targets" },
  project: { stroke: "var(--primary)", label: "project" },
  contains: { stroke: "var(--success)", label: "contains" },
  origin: { stroke: "var(--primary)", label: "origin" },
  depends_on: { stroke: "var(--warning)", dashed: true, label: "depends on" },
  implements: { stroke: "var(--success)", label: "implements" },
  verifies: { stroke: "var(--primary)", dashed: true, label: "verifies" },
  relates_to: { stroke: "var(--muted-foreground)", dashed: true, label: "relates to" },
  reverts: { stroke: "var(--danger)", label: "reverts" },
};

export const CausalEdge = memo(function CausalEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  data,
  markerEnd,
  selected,
}: EdgeProps) {
  const [edgePath, labelX, labelY] = getSmoothStepPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
  });

  const relation = ((data?.relation as string) || "follows").toLowerCase();
  const style = RELATION_STYLE[relation] || RELATION_STYLE.follows;
  const isHighlighted = Boolean(data?.highlighted);
  const isDimmed = Boolean(data?.dimmed);
  const provenance = (data?.provenance as string | undefined) || undefined;

  const labelText =
    isHighlighted && provenance ? `${style.label} · ${provenance}` : style.label;

  return (
    <>
      <BaseEdge
        id={id}
        path={edgePath}
        markerEnd={markerEnd}
        className={isHighlighted ? "knox-edge-active" : undefined}
        style={{
          stroke: isHighlighted ? "var(--success)" : style.stroke,
          strokeWidth: isHighlighted ? 2.75 : selected ? 2 : 1.25,
          strokeDasharray: isHighlighted
            ? "8 5"
            : style.dashed
              ? "4 3"
              : undefined,
          opacity: isHighlighted ? 1 : isDimmed ? 0.14 : selected ? 1 : 0.75,
          filter: isHighlighted
            ? "drop-shadow(0 0 6px color-mix(in srgb, var(--success) 70%, transparent))"
            : undefined,
          transition: "opacity 220ms ease, stroke-width 220ms ease",
        }}
      />
      <EdgeLabelRenderer>
        <div
          style={{
            position: "absolute",
            transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)`,
            pointerEvents: "none",
            opacity: isHighlighted ? 1 : isDimmed ? 0.15 : 1,
            transition: "opacity 220ms ease",
          }}
          className={
            isHighlighted
              ? "px-1.5 py-0.5 rounded-[var(--radius-control)] text-3xs font-mono font-semibold bg-card border border-success text-success shadow-sm select-none nodrag nopan"
              : "px-1 py-0.5 rounded-[var(--radius-control)] text-3xs font-mono bg-card border border-border text-muted-foreground select-none nodrag nopan"
          }
        >
          {labelText}
        </div>
      </EdgeLabelRenderer>
    </>
  );
});
