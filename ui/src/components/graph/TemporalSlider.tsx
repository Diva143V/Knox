import React from "react";
import { GitCompare, Pause, Play, SkipForward } from "lucide-react";
import { cn } from "@/lib/cn";

export type GraphLayerMode = "code" | "decision" | "unified";

export interface TemporalSliderProps {
  minTimestamp: number;
  maxTimestamp: number;
  value: number;
  onChange: (next: number) => void;
  layer: GraphLayerMode;
  onLayerChange: (next: GraphLayerMode) => void;
  disabled?: boolean;
  isPlaying?: boolean;
  onTogglePlay?: () => void;
  onJumpLatest?: () => void;
  baselineTimestamp?: number | null;
  onToggleBaseline?: () => void;
  ticks?: number[];
}

export const TemporalSlider: React.FC<TemporalSliderProps> = ({
  minTimestamp,
  maxTimestamp,
  value,
  onChange,
  layer,
  onLayerChange,
  disabled = false,
  isPlaying = false,
  onTogglePlay,
  onJumpLatest,
  baselineTimestamp = null,
  onToggleBaseline,
  ticks = [],
}) => {
  const formatted = Number.isFinite(value)
    ? new Date(value).toISOString().slice(0, 10)
    : "—";
  const span = Math.max(1, maxTimestamp - minTimestamp);
  const progressRatio = Math.min(1, Math.max(0, (value - minTimestamp) / span));
  const atLatest = value >= maxTimestamp;
  const hasBaseline = baselineTimestamp !== null;
  const layers: { id: GraphLayerMode; label: string }[] = [
    { id: "code", label: "Code Layer" },
    { id: "decision", label: "Decision Layer" },
    { id: "unified", label: "Unified Bridge" },
  ];

  return (
    <div className="flex flex-wrap items-center gap-2.5 rounded-lg border border-border bg-card/95 px-3 py-2 text-xs text-foreground shadow-sm backdrop-blur-md">
      <div className="flex items-center gap-1 rounded-md bg-muted p-0.5 border border-border-subtle">
        {layers.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => onLayerChange(item.id)}
            aria-pressed={layer === item.id}
            className={cn(
              "rounded px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer",
              layer === item.id
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:bg-raised hover:text-foreground"
            )}
          >
            {item.label}
          </button>
        ))}
      </div>

      {onTogglePlay && (
        <button
          type="button"
          onClick={onTogglePlay}
          disabled={disabled}
          aria-label={isPlaying ? "Pause timeline replay" : "Play timeline replay"}
          title={isPlaying ? "Pause timeline replay" : "Play timeline replay"}
          className={cn(
            "inline-flex size-7 shrink-0 items-center justify-center rounded-full border transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed",
            isPlaying
              ? "border-primary bg-primary text-primary-foreground"
              : "border-border bg-raised text-foreground hover:border-primary/60 hover:text-primary"
          )}
        >
          {isPlaying ? <Pause className="size-3.5" /> : <Play className="size-3.5 ml-0.5" />}
        </button>
      )}

      <div
        className={cn(
          "flex items-center gap-2 flex-1 min-w-[180px]",
          disabled && "opacity-50"
        )}
        title={disabled ? "No timeline data yet" : undefined}
      >
        <label htmlFor="knox-temporal-slider" className="text-[11px] text-muted-foreground shrink-0">
          As of
        </label>
        <div className="relative flex-1 flex items-center h-6">
          {/* Atlas-style milestone ticks along the scrubber track */}
          {ticks.length > 0 && (
            <div className="pointer-events-none absolute inset-x-[6px] top-1/2 -translate-y-1/2 h-2">
              {ticks.map((ratio, idx) => (
                <span
                  key={`${ratio}-${idx}`}
                  style={{ left: `${ratio * 100}%` }}
                  className={cn(
                    "absolute top-1/2 -translate-x-1/2 -translate-y-1/2 size-1.5 rounded-full transition-opacity duration-150",
                    ratio <= progressRatio
                      ? "bg-primary opacity-85"
                      : "bg-muted-foreground opacity-35"
                  )}
                />
              ))}
            </div>
          )}
          <input
            id="knox-temporal-slider"
            type="range"
            disabled={disabled}
            min={minTimestamp}
            max={Math.max(minTimestamp + 1, maxTimestamp)}
            value={value}
            onChange={(e) => onChange(Number(e.target.value))}
            className="relative z-10 w-full flex-1 accent-primary disabled:cursor-not-allowed bg-transparent cursor-pointer"
          />
        </div>
        <span className="font-mono text-[11px] text-primary tabular-nums shrink-0">{formatted}</span>
      </div>

      {onToggleBaseline && (
        <button
          type="button"
          onClick={onToggleBaseline}
          disabled={disabled}
          aria-pressed={hasBaseline}
          title={
            hasBaseline
              ? "Clear baseline comparison rings"
              : "Mark current date as baseline (blue = baseline, green = new)"
          }
          className={cn(
            "inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium border transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed",
            hasBaseline
              ? "border-plan/70 bg-plan/15 text-plan"
              : "border-border-subtle bg-raised text-muted-foreground hover:text-foreground hover:border-border"
          )}
        >
          <GitCompare className="size-3" />
          <span>{hasBaseline ? "Baseline on" : "Diff"}</span>
        </button>
      )}

      {onJumpLatest && (
        <button
          type="button"
          onClick={onJumpLatest}
          disabled={disabled || atLatest}
          aria-label="Jump to latest timestamp"
          title="Jump to latest"
          className="inline-flex items-center gap-1 rounded px-1.5 py-1 text-[11px] font-mono text-muted-foreground border border-border-subtle bg-raised hover:text-foreground hover:border-border transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
        >
          <SkipForward className="size-3" />
        </button>
      )}
    </div>
  );
};
