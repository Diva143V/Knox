import { memo } from "react";
import { Handle, Position } from "@xyflow/react";

export interface SubsystemClusterData {
  name: string;
  memberCount: number;
  expanded: boolean;
  onToggle?: (name: string) => void;
}

export const SubsystemClusterNode = memo<{ data: SubsystemClusterData }>(
  function SubsystemClusterNode({ data }) {
    return (
      <button
        type="button"
        onClick={() => data.onToggle?.(data.name)}
        className="relative flex flex-col items-start rounded-xl border border-plan/40 bg-card px-4 py-2.5 text-left shadow-md hover:border-primary transition-colors cursor-pointer"
      >
        <Handle
          type="target"
          position={Position.Top}
          className="!size-2 !bg-primary/80 !border !border-background"
        />
        <div className="flex w-full items-center justify-between gap-3">
          <span className="text-xs font-semibold text-foreground">{data.name}</span>
          <span className="rounded bg-primary/15 px-1.5 py-0.5 text-[10px] text-primary">
            {data.expanded ? "Collapse" : "Expand"}
          </span>
        </div>
        <span className="mt-1 text-[10px] text-muted-foreground">
          {data.memberCount} nodes
        </span>
        <Handle
          type="source"
          position={Position.Bottom}
          className="!size-2 !bg-primary/80 !border !border-background"
        />
      </button>
    );
  }
);

SubsystemClusterNode.displayName = "SubsystemClusterNode";
