import React from 'react';
import { X } from 'lucide-react';

export interface GraphLegendProps {
  showLegend: boolean;
  onToggleLegend: () => void;
  actionNodeCount: number;
  fileNodeCount: number;
  showFileNodes: boolean;
  totalDecisions: number;
}

export const GraphLegend: React.FC<GraphLegendProps> = ({
  showLegend,
  onToggleLegend,
  actionNodeCount,
  fileNodeCount,
  showFileNodes,
  totalDecisions,
}) => {
  if (!showLegend || totalDecisions === 0) return null;

  return (
    <div
      role="region"
      aria-label="Graph legend"
      className="absolute bottom-3 left-3 z-20 max-w-[220px] space-y-1.5 rounded-md border border-[var(--border)] bg-[var(--card)]/95 px-3 py-2 text-xs shadow-sm backdrop-blur-xs"
    >
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="text-overline">Legend</span>
        <button
          type="button"
          onClick={onToggleLegend}
          aria-label="Close legend"
          title="Close legend"
          className="cursor-pointer rounded p-0.5 text-[var(--muted-foreground)] hover:bg-[var(--muted)] hover:text-[var(--foreground)]"
        >
          <X className="size-3" />
        </button>
      </div>

      <div className="flex items-center gap-2 text-[var(--muted-foreground)]">
        <span className="size-2.5 shrink-0 rounded-sm border border-[#4a8ad6]/70 bg-[var(--card)]" />
        <span>
          Decisions <span className="font-mono text-[var(--foreground)]">{actionNodeCount}</span>
        </span>
      </div>

      <div className="flex items-center gap-2 text-[var(--muted-foreground)]">
        <span className="size-2.5 shrink-0 rounded-sm border border-[var(--plan)]/60 bg-[var(--card)]" />
        <span>
          Files <span className="font-mono text-[var(--foreground)]">{fileNodeCount}</span>
          {!showFileNodes && ' (hidden)'}
        </span>
      </div>

      <div className="space-y-1 border-t border-[var(--border-subtle)] pt-1">
        <div className="flex items-center gap-2">
          <span className="h-px w-4 shrink-0 bg-[var(--success)]" />
          <span className="text-[var(--muted-foreground)]">implements / resolves</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="h-px w-4 shrink-0 border-t border-dashed border-[var(--warning)]" />
          <span className="text-[var(--muted-foreground)]">depends / supersedes</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="h-px w-4 shrink-0 border-t border-dashed border-[var(--danger)]" />
          <span className="text-[var(--muted-foreground)]">contradicts</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="h-px w-4 shrink-0 bg-[var(--plan)]" />
          <span className="text-[var(--muted-foreground)]">targets file</span>
        </div>
      </div>
    </div>
  );
};
