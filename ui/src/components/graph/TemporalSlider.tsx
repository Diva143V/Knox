import React from "react";

export type GraphLayerMode = "code" | "decision" | "unified";

export interface TemporalSliderProps {
  minTimestamp: number;
  maxTimestamp: number;
  value: number;
  onChange: (next: number) => void;
  layer: GraphLayerMode;
  onLayerChange: (next: GraphLayerMode) => void;
  disabled?: boolean;
}

export const TemporalSlider: React.FC<TemporalSliderProps> = ({
  minTimestamp,
  maxTimestamp,
  value,
  onChange,
  layer,
  onLayerChange,
  disabled = false,
}) => {
  const formatted = new Date(value).toISOString().slice(0, 10);
  const layers: { id: GraphLayerMode; label: string }[] = [
    { id: "code", label: "Code Layer" },
    { id: "decision", label: "Decision Layer" },
    { id: "unified", label: "Unified Bridge" },
  ];

  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-card/95 px-3 py-2 text-xs text-foreground shadow-sm">
      <div className="flex items-center gap-1 rounded-md bg-muted p-0.5 border border-border-subtle">
        {layers.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => onLayerChange(item.id)}
            className={`rounded px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
              layer === item.id
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:bg-raised hover:text-foreground"
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>
      <div
        className={`flex items-center gap-2 flex-1 min-w-[200px] ${disabled ? "opacity-50" : ""}`}
        title={disabled ? "No timeline data yet" : undefined}
      >
        <label htmlFor="knox-temporal-slider" className="text-[11px] text-muted-foreground">
          As of
        </label>
        <input
          id="knox-temporal-slider"
          type="range"
          disabled={disabled}
          min={minTimestamp}
          max={Math.max(minTimestamp + 1, maxTimestamp)}
          value={value}
          onChange={(e) => onChange(Number(e.target.value))}
          className="flex-1 accent-primary disabled:cursor-not-allowed"
        />
        <span className="font-mono text-[11px] text-primary tabular-nums">{formatted}</span>
      </div>
    </div>
  );
};
