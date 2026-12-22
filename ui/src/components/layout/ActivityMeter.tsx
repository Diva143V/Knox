import React from "react";

export interface ActivityMeterProps {
  mcpActive: boolean;
  measuredOverheadTokens: number;
  avoidedFileTokensEst: number;
  error?: string | null;
}

export const ActivityMeter: React.FC<ActivityMeterProps> = ({
  mcpActive,
  measuredOverheadTokens,
  avoidedFileTokensEst,
  error,
}) => {
  const netEst = avoidedFileTokensEst - measuredOverheadTokens;
  const isNegative = netEst < 0;

  if (error) {
    return (
      <div
        className="inline-flex items-center gap-2 rounded-full border border-danger/40 bg-danger/15 px-3 py-1 text-[11px] font-medium text-danger"
        title={`Token ledger unavailable: ${error}`}
        role="status"
      >
        <span className="h-2 w-2 rounded-full bg-danger" aria-hidden />
        <span>Ledger Error</span>
      </div>
    );
  }

  const pillClasses = isNegative
    ? "border-warning/40 bg-warning/15 text-warning"
    : "border-success/40 bg-success/15 text-success";

  return (
    <div
      className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-[11px] font-medium ${pillClasses}`}
      title={`Measured overhead: ${measuredOverheadTokens} tok | Avoided file reads (~est): ${avoidedFileTokensEst} tok`}
    >
      <span
        className={`h-2 w-2 rounded-full ${mcpActive ? "bg-success" : "bg-muted-foreground"}`}
        aria-hidden
      />
      <span>{mcpActive ? "MCP Live" : "MCP Idle"}</span>
      <span className="opacity-60" aria-hidden>|</span>
      <span className="font-mono">
        {netEst >= 0 ? "+" : ""}
        {netEst.toLocaleString()} tok ~est
      </span>
      <span className="text-[10px] opacity-80">
        ({measuredOverheadTokens.toLocaleString()} measured)
      </span>
    </div>
  );
};
