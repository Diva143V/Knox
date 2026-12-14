import { memo } from 'react';
import {
  BaseEdge,
  EdgeLabelRenderer,
  getSmoothStepPath,
  type EdgeProps,
} from '@xyflow/react';

const RELATION_STYLE: Record<string, { stroke: string; dashed?: boolean; label: string }> = {
  depends_on: { stroke: 'var(--warning)', dashed: true, label: 'depends on' },
  implements: { stroke: 'var(--success)', label: 'implements' },
  verifies: { stroke: 'var(--primary)', dashed: true, label: 'verifies' },
  resolves: { stroke: 'var(--success)', label: 'resolves' },
  contradicts: { stroke: 'var(--danger)', dashed: true, label: 'contradicts' },
  supersedes: { stroke: 'var(--warning)', dashed: true, label: 'supersedes' },
  relates_to: { stroke: 'var(--muted-foreground)', dashed: true, label: 'relates to' },
  targets: { stroke: 'var(--plan)', label: 'targets' },
  origin: { stroke: 'var(--primary)', label: 'origin' },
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

  const relation = String((data?.relation as string) || 'relates_to').toLowerCase();
  const style = RELATION_STYLE[relation] ?? RELATION_STYLE.relates_to;

  return (
    <>
      <BaseEdge
        id={id}
        path={edgePath}
        markerEnd={markerEnd}
        style={{
          stroke: style.stroke,
          strokeWidth: selected ? 2 : 1.35,
          strokeDasharray: style.dashed ? '4 3' : undefined,
          opacity: selected ? 1 : 0.78,
        }}
      />
      <EdgeLabelRenderer>
        <div
          style={{
            position: 'absolute',
            transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)`,
            pointerEvents: 'none',
          }}
          className="nodrag nopan select-none rounded-full border border-[var(--border)] bg-[var(--card)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--muted-foreground)]"
        >
          {style.label}
        </div>
      </EdgeLabelRenderer>
    </>
  );
});
