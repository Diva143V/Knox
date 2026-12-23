export interface ActivityMeterState {
  netEst: number;
  isNegative: boolean;
  netLabel: string;
  statusLabel: string;
}

export function computeActivityMeterState(
  mcpActive: boolean,
  measuredOverheadTokens: number,
  avoidedFileTokensEst: number,
): ActivityMeterState {
  const netEst = avoidedFileTokensEst - measuredOverheadTokens;
  const isNegative = netEst < 0;
  return {
    netEst,
    isNegative,
    netLabel: `${netEst >= 0 ? "+" : ""}${netEst.toLocaleString()} tok ~est`,
    statusLabel: mcpActive ? "MCP Live" : "MCP Idle",
  };
}
