import { memo } from "react";
import {
  BaseEdge,
  EdgeLabelRenderer,
  getSmoothStepPath,
  useViewport,
  type EdgeProps,
} from "@xyflow/react";

/** Token-aligned edge colors across all 5 Knox edge categories. */
const RELATION_STYLE: Record<
  string,
  { stroke: string; dashed?: boolean; dotted?: boolean; label: string; category: string }
> = {
  // Causal
  follows: { stroke: "var(--primary)", label: "follows", category: "causal" },
  caused: { stroke: "var(--primary)", label: "caused", category: "causal" },
  caused_by: { stroke: "var(--success)", label: "caused by", category: "causal" },
  supersedes: { stroke: "var(--warning)", dashed: true, label: "supersedes", category: "causal" },
  superseded_by: { stroke: "var(--warning)", dashed: true, label: "superseded by", category: "causal" },
  depends_on: { stroke: "var(--warning)", dashed: true, label: "depends on", category: "causal" },
  implements: { stroke: "var(--success)", label: "implements", category: "causal" },
  verifies: { stroke: "var(--primary)", dashed: true, label: "verifies", category: "causal" },
  reverts: { stroke: "var(--danger)", label: "reverts", category: "causal" },
  resolves: { stroke: "var(--success)", label: "resolves", category: "causal" },
  // Contradiction
  contradicts: { stroke: "var(--danger)", dashed: true, label: "contradicts", category: "contradiction" },
  // Bridge (decision <-> code)
  decided_on: { stroke: "var(--primary)", dotted: true, label: "decided on", category: "bridge" },
  affects_symbol: { stroke: "var(--primary)", dotted: true, label: "affects", category: "bridge" },
  // Code
  calls: { stroke: "var(--warning)", label: "calls", category: "code" },
  imports: { stroke: "var(--warning)", dashed: true, label: "imports", category: "code" },
  in_subsystem: { stroke: "var(--muted-foreground)", dotted: true, label: "in subsystem", category: "code" },
  // Associative / structural
  targets: { stroke: "var(--muted-foreground)", label: "targets", category: "associative" },
  project: { stroke: "var(--primary)", label: "project", category: "associative" },
  contains: { stroke: "var(--success)", label: "contains", category: "associative" },
  origin: { stroke: "var(--primary)", label: "origin", category: "associative" },
  relates_to: { stroke: "var(--muted-foreground)", dashed: true, label: "relates to", category: "associative" },
};

const CATEGORY_HIGHLIGHT_COLOR: Record<string, string> = {
  causal: "var(--success)",
  contradiction: "var(--danger)",
  bridge: "var(--primary)",
  code: "var(--warning)",
  associative: "var(--muted-foreground)",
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
  const { zoom } = useViewport();
  const [edgePath, labelX, labelY] = getSmoothStepPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
  });

  const relation = ((data?.relation as string) || "follows").toLowerCase();
  const style = RELATION_STYLE[relation] || {
    stroke: "var(--muted-foreground)",
    label: relation.replace(/_/g, " "),
    category: "associative",
  };
  const category = ((data?.category as string) || style.category).toLowerCase();
  const isHighlighted = Boolean(data?.highlighted);
  const isDimmed = Boolean(data?.dimmed);
  const showLabels = data?.showLabels !== false;
  const provenance = (data?.provenance as string | undefined) || undefined;

  const activeStroke = CATEGORY_HIGHLIGHT_COLOR[category] || "var(--success)";
  const labelText =
    isHighlighted && provenance ? `${style.label} · ${provenance}` : style.label;
  const shouldShowLabel = isHighlighted || selected || (showLabels && zoom >= 0.65);

  return (
    <>
      <BaseEdge
        id={id}
        path={edgePath}
        markerEnd={markerEnd}
        className={isHighlighted ? "knox-edge-active" : undefined}
        style={{
          stroke: isHighlighted ? activeStroke : style.stroke,
          strokeWidth: isHighlighted ? 2.75 : selected ? 2 : 1.25,
          strokeDasharray: isHighlighted
            ? "8 5"
            : style.dotted
              ? "2 3"
              : style.dashed
                ? "4 3"
                : undefined,
          opacity: isHighlighted ? 1 : isDimmed ? 0.14 : selected ? 1 : 0.75,
          filter: isHighlighted
            ? `drop-shadow(0 0 6px color-mix(in srgb, ${activeStroke} 70%, transparent))`
            : undefined,
          transition: "opacity 220ms ease, stroke-width 220ms ease",
        }}
      />
      {isHighlighted && (
        <g pointerEvents="none" className="knox-flow-arrows">
          {[0, 0.75].map((delay) => (
            <path
              key={delay}
              d="M -6 -4.5 L 3 0 L -6 4.5 L -3.5 0 Z"
              fill={activeStroke}
              opacity={0.95}
            >
              <animateMotion
                dur="1.5s"
                begin={`${delay}s`}
                repeatCount="indefinite"
                rotate="auto"
                path={edgePath}
              />
            </path>
          ))}
        </g>
      )}
      {shouldShowLabel && (
        <EdgeLabelRenderer>
          <div
            style={{
              position: "absolute",
              transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)`,
              pointerEvents: "none",
              opacity: isHighlighted ? 1 : isDimmed ? 0.15 : 1,
              transition: "opacity 220ms ease",
              borderColor: isHighlighted ? activeStroke : undefined,
              color: isHighlighted ? activeStroke : undefined,
            }}
            className={
              isHighlighted
                ? "px-1.5 py-0.5 rounded-[var(--radius-control)] text-3xs font-mono font-semibold bg-card border shadow-sm select-none nodrag nopan"
                : "px-1 py-0.5 rounded-[var(--radius-control)] text-3xs font-mono bg-card border border-border text-muted-foreground select-none nodrag nopan"
            }
          >
            {labelText}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
});
