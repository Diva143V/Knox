import React from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/cn";

interface GraphLegendProps {
  showLegend: boolean;
  onToggleLegend: () => void;
  actionNodeCount: number;
  fileNodeCount: number;
  showFileNodes: boolean;
  actionsLength: number;
  /** Softly fade behind open top-left filter/layout popovers to avoid overlap clutter. */
  obscured?: boolean;
}

export const GraphLegend: React.FC<GraphLegendProps> = ({
  showLegend,
  onToggleLegend,
  actionNodeCount,
  fileNodeCount,
  showFileNodes,
  actionsLength,
  obscured = false,
}) => {
  if (!showLegend || actionsLength === 0) return null;

  return (
    <div
      className={cn(
        "absolute bottom-[108px] left-3 z-10",
        "bg-card/95 backdrop-blur-xs border border-border rounded-md px-3 py-2 shadow-sm text-xs space-y-1.5",
        "max-w-[220px] max-h-[min(260px,calc(100vh-280px))] overflow-y-auto transition-opacity duration-150",
        obscured && "opacity-0 pointer-events-none",
        "motion-safe:animate-in motion-safe:fade-in-50 motion-safe:duration-150"
      )}
      role="region"
      aria-label="Graph legend"
    >
      <div className="flex items-center justify-between gap-1 mb-1">
        <span className="text-overline">Legend</span>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-4.5 text-muted-foreground hover:text-foreground -mr-1"
          onClick={onToggleLegend}
          title="Close legend"
          aria-label="Close legend"
        >
          <X className="size-3" />
        </Button>
      </div>
      <div className="flex items-center gap-2 text-muted-foreground">
        <span className="size-2.5 rounded-sm border border-success/50 bg-card shrink-0" />
        <span>
          Action nodes{" "}
          <span className="font-mono text-foreground">{actionNodeCount}</span>
        </span>
      </div>
      <div className="flex items-center gap-2 text-muted-foreground">
        <span className="size-2.5 rounded-sm border border-plan/50 bg-card shrink-0" />
        <span>
          File nodes{" "}
          <span className="font-mono text-foreground">{fileNodeCount}</span>
          {!showFileNodes && " (hidden)"}
        </span>
      </div>
      <div className="pt-1 border-t border-border-subtle space-y-1">
        <div className="flex items-center gap-2">
          <span className="w-4 h-px bg-success shrink-0" />
          <span className="text-muted-foreground">causal (caused by / implements)</span>
        </div>
        <div className="flex items-center gap-2">
          <span
            className="w-4 h-px shrink-0 border-t border-dashed border-danger"
            aria-hidden
          />
          <span className="text-muted-foreground">contradicts / reverts</span>
        </div>
        <div className="flex items-center gap-2">
          <span
            className="w-4 h-px shrink-0 border-t border-dotted border-primary"
            aria-hidden
          />
          <span className="text-muted-foreground">bridge (decided on / affects)</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="w-4 h-px bg-warning shrink-0" />
          <span className="text-muted-foreground">code (calls / imports)</span>
        </div>
        <div className="flex items-center gap-2">
          <span
            className="w-4 h-px shrink-0 border-t border-dashed border-muted-foreground"
            aria-hidden
          />
          <span className="text-muted-foreground">associative (relates to)</span>
        </div>
      </div>
    </div>
  );
};

