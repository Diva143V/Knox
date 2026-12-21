import React from "react";

export type GraphLayerMode = "code" | "decision" | "unified";

export interface TemporalSliderProps {
  minTimestamp: number;
  maxTimestamp: number;
  value: number;
  onChange: (next: number) => void;
  layer: GraphLayerMode;
  onLayerChange: (next: GraphLayerMode) => void;
}

export const TemporalSlider: React.FC<TemporalSliderProps> = ({
  minTimestamp,
  maxTimestamp,
  value,
  onChange,
  layer,
  onLayerChange,
}) => {
  const formatted = new Date(value).toISOString().slice(0, 10);
  const layers: { id: GraphLayerMode; label: string }[] = [
    { id: "code", label: "Code Layer" },
    { id: "decision", label: "Decision Layer" },
    { id: "unified", label: "Unified Bridge" },
  ];

  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border border-slate-700/70 bg-slate-900/90 px-3 py-2 text-xs text-slate-200">
      <div className="flex items-center gap-1 rounded-md bg-slate-800 p-0.5">
        {layers.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => onLayerChange(item.id)}
            className={`rounded px-2 py-1 text-[11px] font-medium transition-colors ${
              layer === item.id
                ? "bg-cyan-600 text-white"
                : "text-slate-300 hover:bg-slate-700"
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>
      <div className="flex items-center gap-2 flex-1 min-w-[200px]">
        <span className="text-[11px] text-slate-400">As of</span>
        <input
          type="range"
          min={minTimestamp}
          max={Math.max(minTimestamp + 1, maxTimestamp)}
          value={value}
          onChange={(e) => onChange(Number(e.target.value))}
          className="flex-1 accent-cyan-500"
        />
        <span className="font-mono text-[11px] text-cyan-300">{formatted}</span>
      </div>
    </div>
  );
};
