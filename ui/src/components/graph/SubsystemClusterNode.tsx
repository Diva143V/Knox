import React from "react";

export interface SubsystemClusterData {
  name: string;
  memberCount: number;
  expanded: boolean;
  onToggle?: (name: string) => void;
}

export const SubsystemClusterNode: React.FC<{ data: SubsystemClusterData }> = ({ data }) => {
  return (
    <button
      type="button"
      onClick={() => data.onToggle?.(data.name)}
      className="flex flex-col items-start rounded-xl border border-indigo-500/50 bg-indigo-950/70 px-4 py-2.5 text-left shadow-md hover:border-indigo-400 transition-colors"
    >
      <div className="flex w-full items-center justify-between gap-3">
        <span className="text-xs font-semibold text-indigo-100">{data.name}</span>
        <span className="rounded bg-indigo-500/20 px-1.5 py-0.5 text-[10px] text-indigo-200">
          {data.expanded ? "Collapse" : "Expand"}
        </span>
      </div>
      <span className="mt-1 text-[10px] text-indigo-300">
        {data.memberCount} nodes
      </span>
    </button>
  );
};
