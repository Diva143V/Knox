import { useCallback, useEffect, useState } from "react";
import { KnoxAPI } from "@/services/api";
import type { LedgerSummary } from "@/types/knox";

export interface UseTokenLedgerSummaryOptions {
  profile?: string | null;
  repoPath?: string | null;
  refreshKey?: unknown;
}

export interface UseTokenLedgerSummaryResult {
  summary: LedgerSummary | null;
  measuredOverheadTokens: number;
  avoidedFileTokensEst: number;
  mcpActive: boolean;
  isLoading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
}

function formatLedgerError(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

export function useTokenLedgerSummary(
  options: UseTokenLedgerSummaryOptions = {}
): UseTokenLedgerSummaryResult {
  const { profile = null, repoPath = null, refreshKey } = options;
  const [summary, setSummary] = useState<LedgerSummary | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchSummary = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const next = await KnoxAPI.getTokenLedgerSummary(profile, repoPath);
      setSummary(next);
    } catch (err) {
      setError(formatLedgerError(err));
    } finally {
      setIsLoading(false);
    }
  }, [profile, repoPath]);

  useEffect(() => {
    let cancelled = false;
    setIsLoading(true);
    setError(null);
    KnoxAPI.getTokenLedgerSummary(profile, repoPath)
      .then((next) => {
        if (!cancelled) {
          setSummary(next);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(formatLedgerError(err));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setIsLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [profile, repoPath, refreshKey]);

  const measuredOverheadTokens = summary
    ? (summary.total_schema_tax ?? 0) +
      (summary.total_write_tokens ?? 0) +
      (summary.total_read_tokens ?? 0)
    : 0;
  const avoidedFileTokensEst = summary?.total_avoided_file_tokens_est ?? 0;
  const mcpActive = (summary?.total_calls ?? 0) > 0;

  return {
    summary,
    measuredOverheadTokens,
    avoidedFileTokensEst,
    mcpActive,
    isLoading,
    error,
    refresh: fetchSummary,
  };
}
