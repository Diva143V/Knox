import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  Controls,
  ReactFlow,
  type Edge,
  type Node,
  type ReactFlowInstance,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { Database, Network, Plus } from 'lucide-react';
import type { KnoxCapabilities } from '../../../../src/domain/authPolicy';
import type {
  DecisionKind,
  DecisionRelation,
  KnoxDecision,
} from '../../../../src/domain/types';
import type { GraphDisplayMode } from '../../lib/graphLayout';
import { useOptionalKnoxWorkspace } from '../../context/KnoxWorkspace';
import { ActionNode } from './ActionNode';
import { CausalEdge } from './CausalEdge';
import { CircleNode } from './CircleNode';
import { FileNode } from './FileNode';
import { GraphLegend } from './GraphLegend';
import { GraphMiniMap } from './GraphMiniMap';
import { GraphToolbars } from './GraphToolbars';
import { ProjectRootNode } from './ProjectRootNode';
import { buildRichGraphViewModel, scoreGraphSearchMatches } from './graphViewModel';

const nodeTypes = {
  projectRootNode: ProjectRootNode,
  actionNode: ActionNode,
  fileNode: FileNode,
  circleNode: CircleNode,
};

const edgeTypes = {
  causalEdge: CausalEdge,
};

export interface KnoxGraphCanvasProps {
  projectKey?: string;
  decisions?: KnoxDecision[];
  relations?: DecisionRelation[];
  selectedDecisionId: string | null;
  currentOnly: boolean;
  capabilities?: KnoxCapabilities;
  onSelectDecision: (decisionId: string | null) => void;
  onToggleCurrentOnly?: () => void;
  onOpenQuickThought?: () => void;
  onLoadSampleData?: () => void;
  isLoadingSampleData?: boolean;
}

export const KnoxGraphCanvas: React.FC<KnoxGraphCanvasProps> = ({
  projectKey: projectKeyProp,
  decisions: decisionsProp,
  relations: relationsProp,
  selectedDecisionId,
  currentOnly,
  capabilities: capabilitiesProp,
  onSelectDecision,
  onToggleCurrentOnly,
  onOpenQuickThought,
  onLoadSampleData,
  isLoadingSampleData = false,
}) => {
  const workspace = useOptionalKnoxWorkspace();
  const projectKey = projectKeyProp ?? workspace?.projectKey ?? '';
  const decisions = decisionsProp ?? workspace?.decisions ?? [];
  const relations = relationsProp ?? workspace?.relations ?? [];
  const capabilities = capabilitiesProp ?? workspace?.effectiveCapabilities;
  const canMutate = capabilities?.canMutateDecisions ?? true;
  const [viewMode, setViewMode] = useState<GraphDisplayMode>('cards');
  const [kindFilter, setKindFilter] = useState<DecisionKind | 'all'>('all');
  const [actorFilter, setActorFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [showFileNodes, setShowFileNodes] = useState<boolean>(true);
  const [showLegend, setShowLegend] = useState<boolean>(true);
  const [showMinimap, setShowMinimap] = useState<boolean>(true);
  const rfRef = useRef<ReactFlowInstance | null>(null);

  const availableActors = useMemo(() => {
    const actors = new Set<string>();
    for (const d of decisions) {
      if (d.actor) actors.add(d.actor);
    }
    return Array.from(actors).sort();
  }, [decisions]);

  const searchMatches = useMemo(
    () => scoreGraphSearchMatches(decisions, searchQuery),
    [decisions, searchQuery],
  );

  const handleSelectDecisionObj = useCallback(
    (decision: KnoxDecision) => {
      onSelectDecision(decision.id);
    },
    [onSelectDecision],
  );

  const { nodes, edges, stats } = useMemo(() => {
    const vm = buildRichGraphViewModel({
      projectKey,
      decisions,
      relations,
      filter: {
        kind: kindFilter,
        actor: actorFilter,
        currentOnly,
        search: searchQuery,
      },
      mode: viewMode,
      showFileNodes,
      selectedDecisionId,
    });

    const nodesWithCallbacks: Node[] = vm.nodes.map((node) => ({
      ...node,
      data: {
        ...node.data,
        onSelect: handleSelectDecisionObj,
      },
    }));

    return {
      nodes: nodesWithCallbacks,
      edges: vm.edges as Edge[],
      stats: vm.stats,
    };
  }, [
    projectKey,
    decisions,
    relations,
    kindFilter,
    actorFilter,
    currentOnly,
    searchQuery,
    viewMode,
    showFileNodes,
    selectedDecisionId,
    handleSelectDecisionObj,
  ]);

  const handleFitView = useCallback(() => {
    rfRef.current?.fitView({ padding: 0.2, duration: 250 });
  }, []);

  const handleResetFilters = useCallback(() => {
    setKindFilter('all');
    setActorFilter('all');
    setSearchQuery('');
    setShowFileNodes(true);
  }, []);

  const handleSelectSearchMatch = useCallback(
    (decision: KnoxDecision) => {
      setSearchQuery(decision.summary);
      onSelectDecision(decision.id);
      const target = nodes.find((n) => n.id === decision.id);
      if (target && rfRef.current) {
        void rfRef.current.setCenter(target.position.x + 120, target.position.y + 50, {
          zoom: 1.05,
          duration: 300,
        });
      }
    },
    [nodes, onSelectDecision],
  );

  if (decisions.length === 0) {
    return (
      <div className="relative flex h-full min-h-[420px] flex-col items-center justify-center gap-3 p-8 text-center">
        <div className="flex size-12 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--card)] text-[var(--primary)]">
          <Network className="size-6" aria-hidden />
        </div>
        <h2 className="text-sm font-semibold text-[var(--foreground)]">
          No decisions recorded yet
        </h2>
        <p className="max-w-sm text-xs text-[var(--muted-foreground)]">
          Record a quick thought, import a transcript, or connect an MCP agent to build your
          project&apos;s causal decision graph.
        </p>
        <div className="flex flex-wrap items-center justify-center gap-2">
          {onLoadSampleData && (
            <button
              type="button"
              disabled={!canMutate || isLoadingSampleData}
              onClick={onLoadSampleData}
              className="flex cursor-pointer items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--card)] px-3 py-1.5 text-xs font-medium text-[var(--foreground)] hover:border-[var(--primary)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Database className="size-3.5 text-[var(--primary)]" aria-hidden />
              {isLoadingSampleData ? 'Loading…' : 'Load Sample Data'}
            </button>
          )}
          {onOpenQuickThought && (
            <button
              type="button"
              disabled={!canMutate}
              onClick={onOpenQuickThought}
              className="flex cursor-pointer items-center gap-1.5 rounded-md bg-[var(--primary)] px-3 py-1.5 text-xs font-medium text-[var(--primary-foreground)] hover:bg-[var(--primary-hover)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Plus className="size-3.5" aria-hidden />
              Record Thought or Doubt
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="relative h-full min-h-[480px] w-full bg-[var(--background)]">
      <GraphToolbars
        viewMode={viewMode}
        onChangeViewMode={setViewMode}
        kindFilter={kindFilter}
        onKindFilterChange={setKindFilter}
        actorFilter={actorFilter}
        onActorFilterChange={setActorFilter}
        availableActors={availableActors}
        currentOnly={currentOnly}
        onToggleCurrentOnly={onToggleCurrentOnly}
        showFileNodes={showFileNodes}
        onToggleFileNodes={() => setShowFileNodes((v) => !v)}
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        searchMatches={searchMatches}
        onSelectSearchMatch={handleSelectSearchMatch}
        onFitView={handleFitView}
        showLegend={showLegend}
        onToggleLegend={() => setShowLegend((v) => !v)}
        showMinimap={showMinimap}
        onToggleMinimap={() => setShowMinimap((v) => !v)}
        onOpenQuickThought={onOpenQuickThought}
        canMutate={canMutate}
        onResetFilters={handleResetFilters}
      />

      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onInit={(instance) => {
          rfRef.current = instance;
        }}
        onPaneClick={() => onSelectDecision(null)}
        onNodeClick={(_event, node) => {
          const decision = (node.data as { decision?: KnoxDecision })?.decision;
          if (decision) onSelectDecision(decision.id);
        }}
        fitView
        fitViewOptions={{ padding: 0.22 }}
        minZoom={0.2}
        maxZoom={2}
        proOptions={{ hideAttribution: true }}
      >
        <Background
          variant={BackgroundVariant.Dots}
          gap={20}
          size={1}
          color="var(--border)"
        />
        <Controls
          showInteractive={false}
          className="!border !border-[var(--border)] !bg-[var(--card)] !text-[var(--foreground)]"
        />
        <GraphMiniMap visible={showMinimap} />
      </ReactFlow>

      <GraphLegend
        showLegend={showLegend}
        onToggleLegend={() => setShowLegend((v) => !v)}
        actionNodeCount={stats.actionCount}
        fileNodeCount={stats.fileCount}
        showFileNodes={showFileNodes}
        totalDecisions={decisions.length}
      />
    </div>
  );
};
