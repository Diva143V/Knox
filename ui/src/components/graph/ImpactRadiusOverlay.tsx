import React from "react";
import { useViewport } from "@xyflow/react";

export interface ImpactRadiusOverlayProps {
  visible: boolean;
  centerWorld: { x: number; y: number } | null;
  reachCount: number;
  hopCounts?: Record<number, number>;
  maxHops?: number;
}

const HOP_RADII_WORLD = [170, 310, 450];
const HOP_COLORS = ["var(--success)", "var(--primary)", "var(--plan)"];

/**
 * Graph Atlas **Impact Radius** overlay (prototype 13):
 * Draws concentric dashed hop-depth rings around the focused/pinned node in
 * screen coordinates derived from React Flow's viewport transform.
 */
export const ImpactRadiusOverlay: React.FC<ImpactRadiusOverlayProps> = ({
  visible,
  centerWorld,
  reachCount,
  hopCounts,
  maxHops = 3,
}) => {
  const { x: vpX, y: vpY, zoom } = useViewport();

  if (!visible || !centerWorld) return null;

  const cx = centerWorld.x * zoom + vpX;
  const cy = centerWorld.y * zoom + vpY;
  const rings = HOP_RADII_WORLD.slice(0, Math.min(3, Math.max(1, maxHops)));

  return (
    <svg
      aria-hidden="true"
      className="knox-impact-rings pointer-events-none absolute inset-0 z-[5] h-full w-full overflow-visible"
    >
      {rings.map((worldR, idx) => {
        const r = worldR * zoom;
        if (r < 12 || r > 2600) return null;
        const color = HOP_COLORS[idx] ?? "var(--primary)";
        const hop = idx + 1;
        const isOutermost = idx === rings.length - 1;
        const hopLabel = hopCounts
          ? `${hop} hop${hop === 1 ? "" : "s"} · ${hopCounts[hop] ?? 0}`
          : isOutermost
            ? `${hop} hop${hop === 1 ? "" : "s"} · ${reachCount} in reach`
            : `${hop} hop${hop === 1 ? "" : "s"}`;
        return (
          <g key={hop}>
            <circle
              cx={cx}
              cy={cy}
              r={r}
              fill="none"
              stroke={color}
              strokeWidth={hop === 1 ? 1.5 : 1.1}
              strokeOpacity={hop === 1 ? 0.55 : hop === 2 ? 0.38 : 0.25}
              strokeDasharray={hop === 1 ? "6 4" : "3 5"}
            />
            {zoom >= 0.45 && (
              <text
                x={cx + 6}
                y={cy - r + 13}
                fill={color}
                fontSize="10"
                fontFamily="var(--font-mono)"
                opacity={0.85}
              >
                {hopLabel}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
};
