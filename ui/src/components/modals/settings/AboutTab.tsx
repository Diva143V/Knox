import React, { useState } from "react";
import { Compass, BookOpen, Download, RefreshCw } from "lucide-react";
import { useKnoxStore } from "@/store/useKnoxStore";
import { Button } from "@/components/ui/Button";
import { APP_VERSION } from "@/lib/navigation";
import {
  checkForAppUpdate,
  formatUpdateStatus,
  installAppUpdate,
  type UpdateState,
} from "@/lib/updater";

export const AboutTab: React.FC = () => {
  const { closeSettings, openTour, setOnboardingOpen } = useKnoxStore();
  const [updateState, setUpdateState] = useState<UpdateState>({ status: "idle" });

  const busy =
    updateState.status === "checking" ||
    updateState.status === "downloading" ||
    updateState.status === "installing";

  const handleCheckUpdates = async () => {
    setUpdateState({ status: "checking" });
    const next = await checkForAppUpdate();
    setUpdateState(next);
  };

  const handleInstallUpdate = async () => {
    const next = await installAppUpdate((progress) => {
      setUpdateState(progress);
    });
    setUpdateState(next);
  };

  return (
    <div className="space-y-6 animate-in fade-in-50 duration-150">
      <div>
        <h3 className="text-sm font-semibold text-foreground">About Knox</h3>
        <p className="text-xs text-muted-foreground">
          Architectural knowledge graph for AI-assisted software development
        </p>
      </div>

      <div className="p-4 rounded-xl border border-border bg-card/60 space-y-4">
        <div className="flex items-center gap-3">
          <div className="size-12 rounded-xl bg-primary/15 border border-primary/30 flex items-center justify-center text-primary text-xl font-bold">
            ️
          </div>
          <div>
            <h4 className="text-base font-bold text-foreground tracking-tight">Knox Desktop</h4>
            <p className="text-xs text-muted-foreground font-mono">
              v{APP_VERSION} &bull; Rust 1.85+ (Edition 2024) &bull; Tauri v2.2
            </p>
          </div>
        </div>

        <p className="text-xs text-muted-foreground leading-relaxed">
          Knox acts as persistent, external long-term memory for AI coding agents (Antigravity, Cursor, Claude Code, Gemini CLI).
          All architectural decisions, implementation actions, and human git commits are indexed into a local-first RelateDB knowledge graph with zero telemetry tracking.
        </p>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-border font-mono text-2xs">
          <div>
            <span className="text-muted-foreground block uppercase">Subsystem</span>
            <span className="text-foreground font-semibold">Windows GUI</span>
          </div>
          <div>
            <span className="text-muted-foreground block uppercase">Database</span>
            <span className="text-foreground font-semibold">RelateDB (Parquet/WAL)</span>
          </div>
          <div>
            <span className="text-muted-foreground block uppercase">Frontend</span>
            <span className="text-foreground font-semibold">React 19 + Tailwind v4</span>
          </div>
          <div>
            <span className="text-muted-foreground block uppercase">License</span>
            <span className="text-foreground font-semibold">MIT License</span>
          </div>
        </div>

        {/* Software Updates */}
        <div className="pt-3 border-t border-border flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <span className="text-2xs font-mono uppercase tracking-wide text-muted-foreground block">
              Updates
            </span>
            <p className="text-xs text-foreground mt-0.5">
              {formatUpdateStatus(updateState)}
            </p>
            {updateState.status === "downloading" && typeof updateState.progress === "number" && (
              <div className="mt-1.5 h-1.5 w-48 rounded-full bg-muted overflow-hidden">
                <div
                  className="h-full bg-primary transition-all duration-150"
                  style={{ width: `${Math.min(100, Math.max(0, Math.round(updateState.progress)))}%` }}
                />
              </div>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {updateState.status === "available" && (
              <Button
                type="button"
                variant="primary"
                size="sm"
                onClick={() => void handleInstallUpdate()}
                disabled={busy}
                className="gap-1.5"
              >
                <Download className="size-3.5" aria-hidden />
                <span>Install &amp; Restart</span>
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void handleCheckUpdates()}
              disabled={busy}
              className="gap-1.5"
            >
              <RefreshCw
                className={`size-3.5 text-primary ${updateState.status === "checking" ? "animate-spin" : ""}`}
                aria-hidden
              />
              <span>{updateState.status === "checking" ? "Checking…" : "Check for Updates"}</span>
            </Button>
          </div>
        </div>

        {/* Quick Action Guides */}
        <div className="pt-2 border-t border-border flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              closeSettings();
              openTour();
            }}
            className="gap-1.5"
          >
            <Compass className="size-3.5 text-primary" />
            <span>Getting Started Tour</span>
          </Button>

          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              closeSettings();
              setOnboardingOpen(true);
            }}
            className="gap-1.5"
          >
            <BookOpen className="size-3.5 text-primary" />
            <span>Setup & MCP Wizard</span>
          </Button>
        </div>
      </div>
    </div>
  );
};
