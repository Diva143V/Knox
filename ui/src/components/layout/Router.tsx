import React, { useEffect } from "react";
import { useKnoxStore } from "@/store/useKnoxStore";
import { KnoxAPI } from "@/services/api";
import { isValidTab } from "@/types/ui";
import { DashboardView } from "@/components/views/DashboardView";
import { KnoxGraphCanvas } from "@/components/graph/KnoxGraphCanvas";
import { QueryView } from "@/components/views/QueryView";
import { StatsView } from "@/components/views/StatsView";
import { IngestView } from "@/components/views/IngestView";
import { ScanView } from "@/components/views/ScanView";
import { McpView } from "@/components/views/McpView";
import { WorkspaceView } from "@/components/views/WorkspaceView";
import { AgentView } from "@/components/views/AgentView";

export const Router: React.FC = () => {
  const {
    activeTab,
    setActiveTab,
    actions,
    config,
    activeProjectScope,
    setSelectedAction,
  } = useKnoxStore();

  const openDoubts = actions
    .filter((a) => a.action_type.toLowerCase() === "doubt" && a.is_current)
    .map((a) => ({ id: a.id, summary: a.summary }));

  const handleAsk = async (question: string, requireRemote: boolean) => {
    const egress = Boolean(config?.allow_cloud_egress);
    if (requireRemote && !egress) {
      return {
        answer: "Egress Gate is disabled (projects.egress = 0); remote model calls are blocked.",
        citations: [],
        grounded: false,
      };
    }
    const res = await KnoxAPI.askKnox(question, activeProjectScope ?? null, null);
    return {
      answer: res.answer,
      citations: (res.citations ?? []).map((c) => c.action_id),
      grounded: Boolean(res.grounded),
    };
  };

  const handleSelectCitation = (nodeId: string) => {
    const match = actions.find((a) => a.id === nodeId);
    if (match) {
      setSelectedAction(match);
    }
    setActiveTab("graph");
  };

  // Listen to browser / desktop hash navigation (back/forward history)
  useEffect(() => {
    const handleHashChange = () => {
      const hash = window.location.hash.replace(/^#\/?/, "").toLowerCase();
      if (hash && isValidTab(hash) && hash !== useKnoxStore.getState().activeTab) {
        setActiveTab(hash);
      }
    };

    window.addEventListener("hashchange", handleHashChange);
    return () => window.removeEventListener("hashchange", handleHashChange);
  }, [setActiveTab]);

  // Synchronize URL hash when activeTab changes internally
  useEffect(() => {
    const currentHash = window.location.hash.replace(/^#\/?/, "").toLowerCase();
    if (currentHash !== activeTab) {
      window.location.hash = `#/${activeTab}`;
    }
  }, [activeTab]);

  switch (activeTab) {
    case "dashboard":
      return <DashboardView />;
    case "graph":
      return <KnoxGraphCanvas />;
    case "query":
      return <QueryView />;
    case "agent":
      return (
        <AgentView
          egressEnabled={Boolean(config?.allow_cloud_egress)}
          openDoubts={openDoubts}
          onAsk={handleAsk}
          onSelectCitation={handleSelectCitation}
        />
      );
    case "stats":
      return <StatsView />;
    case "ingest":
      return <IngestView />;
    case "scanner":
      return <ScanView />;
    case "mcp":
      return <McpView />;
    case "workspace":
      return <WorkspaceView />;
    default:
      return <DashboardView />;
  }
};
