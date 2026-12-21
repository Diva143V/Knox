import React from "react";

export type ProvenanceTag = "EXTRACTED" | "INFERRED";

export interface CodeNodeData {
  label: string;
  filePath: string;
  kind: "file" | "symbol";
  subsystem?: string;
  provenance: ProvenanceTag;
  closedAt?: string | null;
}

export const CodeNode: React.FC<{ data: CodeNodeData }> = ({ data }) => {
  const isClosed = Boolean(data.closedAt);
  const badgeClasses =
    data.provenance === "EXTRACTED"
      ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/40"
      : "bg-amber-500/15 text-amber-300 border-amber-500/40";

  return (
    <div
      className={`rounded-lg border px-3 py-2 text-xs shadow-sm transition-opacity ${
        isClosed
          ? "opacity-45 border-slate-600 bg-slate-900/60"
          : "border-cyan-500/40 bg-slate-900/90"
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono font-semibold text-cyan-200 truncate max-w-[180px]">
          {data.label}
        </span>
        <span className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${badgeClasses}`}>
          {data.provenance}
        </span>
      </div>
      <div className="mt-1 text-[10px] text-slate-400 truncate max-w-[220px]">
        {data.filePath}
      </div>
      {data.subsystem && (
        <div className="mt-1 text-[10px] text-indigo-300">
          cluster: {data.subsystem}
        </div>
      )}
      {isClosed && (
        <div className="mt-1 text-[10px] text-rose-300">
          closed {data.closedAt}
        </div>
      )}
    </div>
  );
};
