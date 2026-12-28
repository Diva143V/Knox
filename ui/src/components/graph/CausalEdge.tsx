import { memo } from "react";
import {
  BaseEdge,
  EdgeLabelRenderer,
  getBezierPath,
  useStore,
  type EdgeProps,
} from "@xyflow/react";
import {
  FLOW_DOT_CYCLE_SEC,
  computeFlowDotPhase,
} from "./KnoxGraphCanvas/graphAtlasEffects";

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
  const isZoomedForLabels = useStore((s) => s.transform[2] >= 0.65);
  const [edgePath, labelX, labelY] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
    curvature: 0.34,
  });

  const relation = ((data?.relation as string) || "follows").toLowerCase();
  const style = RELATION_STYLE[relation] || {
    stroke: "var(--muted-foreground)",
    label: relation.replace(/_/g, " "),
    category: "associative",
  };
  const category = ((data?.category as string) || style.category).toLowerCase();
  const isHighlighted = Boolean(data?.highlighted);
  const isHoverHot = Boolean(data?.isHoverHot);
  const isDimmed = Boolean(data?.dimmed) || Boolean(data?.isAtlasDimmed);
  const allowFlowDots = Boolean(data?.allowFlowDots);
  const isDrift = category === "contradiction";
  const showLabels = data?.showLabels !== false;
  const provenance = (data?.provenance as string | undefined) || undefined;

  const isStrong = isHighlighted || Boolean(selected);
  const isActiveOrHot = isStrong || isHoverHot;
  const activeStroke = CATEGORY_HIGHLIGHT_COLOR[category] || "var(--success)";
  const labelText =
    isHighlighted && provenance ? `${style.label} · ${provenance}` : style.label;
  const shouldShowLabel = isActiveOrHot || (showLabels && isZoomedForLabels);

  const flowPhase = computeFlowDotPhase(sourceX, targetY, FLOW_DOT_CYCLE_SEC);
  const edgeClass = isHighlighted
    ? isDrift
      ? "knox-edge-active knox-edge-drift"
      : "knox-edge-active"
    : isHoverHot && isDrift
      ? "knox-edge-drift"
      : undefined;

  return (
    <>
      {/* Atlas-style wide low-opacity under-glow halo on strong / hovered links */}
      {isActiveOrHot && (
        <path
          d={edgePath}
          fill="none"
          stroke={activeStroke}
          strokeWidth={isStrong ? 8 : 6}
          strokeOpacity={isStrong ? 0.18 : 0.13}
          strokeLinecap="round"
          pointerEvents="none"
          style={{ transition: "stroke-opacity 220ms ease" }}
        />
      )}
      <BaseEdge
        id={id}
        path={edgePath}
        markerEnd={markerEnd}
        className={edgeClass}
        style={{
          stroke: isActiveOrHot ? activeStroke : style.stroke,
          strokeWidth: isHighlighted ? 2.6 : selected ? 2.1 : isHoverHot ? 1.85 : 1.25,
          strokeDasharray: isHighlighted
            ? "8 5"
            : isHoverHot && style.dotted
              ? "5 4"
              : style.dotted
                ? "2 3"
                : style.dashed
                  ? "4 3"
                  : undefined,
          opacity: isStrong ? 1 : isHoverHot ? 0.92 : isDimmed ? 0.14 : 0.68,
          filter: isStrong
            ? `drop-shadow(0 0 6px color-mix(in srgb, ${activeStroke} 65%, transparent))`
            : undefined,
          transition: "opacity 220ms ease, stroke-width 220ms ease",
        }}
      />
      {/* Directional arrowheads on active causal trace replay edges */}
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
      {/* Traveling luminous Bezier flow dots (Atlas motion primitive, capped & motion-gated) */}
      {allowFlowDots && isActiveOrHot && !isHighlighted && (
        <g pointerEvents="none" className="knox-flow-dots">
          <g>
            <circle r={5.5} fill={activeStroke} opacity={0.3} />
            <circle r={2.25} fill="var(--foreground)" opacity={0.95} />
            <animateMotion
              dur={`${FLOW_DOT_CYCLE_SEC}s`}
              begin={`-${flowPhase}s`}
              repeatCount="indefinite"
              path={edgePath}
            />
          </g>
        </g>
      )}
      {shouldShowLabel && (
        <EdgeLabelRenderer>
          <div
            style={{
              position: "absolute",
              transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)`,
              pointerEvents: "none",
              opacity: isActiveOrHot ? 1 : isDimmed ? 0.15 : 1,
              transition: "opacity 220ms ease",
              borderColor: isActiveOrHot ? activeStroke : undefined,
              color: isActiveOrHot ? activeStroke : undefined,
            }}
            className={
              isActiveOrHot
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
