import React from "react";

export interface ActivityMeterProps {
  mcpActive: boolean;
  measuredOverheadTokens: number;
  avoidedFileTokensEst: number;
}

export const ActivityMeter: React.FC<ActivityMeterProps> = ({
  mcpActive,
  measuredOverheadTokens,
  avoidedFileTokensEst,
}) => {
  const netEst = avoidedFileTokensEst - measuredOverheadTokens;
  const isNegative = netEst < 0;
  const pillClasses = isNegative
    ? "border-amber-500/50 bg-amber-500/10 text-amber-200"
    : "border-emerald-500/50 bg-emerald-500/10 text-emerald-200";

  return (
    <div
      className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-[11px] font-medium ${pillClasses}`}
      title={`Measured overhead: ${measuredOverheadTokens} tok | Avoided file reads (~est): ${avoidedFileTokensEst} tok`}
    >
      <span
        className={`h-2 w-2 rounded-full ${mcpActive ? "bg-emerald-400" : "bg-slate-500"}`}
      />
      <span>{mcpActive ? "MCP Live" : "MCP Idle"}</span>
      <span className="opacity-60">|</span>
      <span className="font-mono">
        {netEst >= 0 ? "+" : ""}
        {netEst.toLocaleString()} tok ~est
      </span>
      <span className="text-[10px] opacity-75">
        ({measuredOverheadTokens.toLocaleString()} measured)
      </span>
    </div>
  );
};
