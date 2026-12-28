import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import {
  ReactFlow,
  Background,
  BackgroundVariant,
  Controls,
  useNodesState,
  useEdgesState,
  type Node,
  type NodeChange,
  type Edge,
  type ReactFlowInstance,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";

import { useKnoxStore } from "@/store/useKnoxStore";
import { ActionNode } from "../ActionNode";
import { FileNode } from "../FileNode";
import { ProjectRootNode } from "../ProjectRootNode";
import { CausalEdge } from "../CausalEdge";
import { CircleNode, type CircleNodeData } from "../CircleNode";
import { CodeNode } from "../CodeNode";
import { SubsystemClusterNode } from "../SubsystemClusterNode";
import { TemporalSlider, type GraphLayerMode } from "../TemporalSlider";
import { GraphToolbars } from "../GraphToolbars";
import { GraphLegend } from "../GraphLegend";
import { GraphPhysicsControls } from "../GraphPhysicsControls";
import { LiveTraceOverlay } from "../LiveTraceOverlay";
import { ImpactRadiusOverlay } from "../ImpactRadiusOverlay";
import { useGraphLayout } from "@/hooks/useGraphLayout";
import { useLivePhysics } from "@/hooks/useLivePhysics";
import { useReducedMotion } from "@/hooks/useReducedMotion";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import {
  Network,
  RotateCcw,
  UploadCloud,
  RefreshCw,
} from "lucide-react";
import type { CodeLayerSnapshot, KnoxAction, Project } from "@/types/knox";
import { KnoxAPI } from "@/services/api";
import { normalizeActionType, normalizeActor } from "@/types/domain";
import { scopedProjectsForGraph } from "@/lib/projectScope";
import { warnGraphStorage } from "./graphStorage";
import { withNodeDimensions } from "./graphNodeDimensions";
import { GRAPH_MARKERS } from "./graphMarkers";
import { appendCodeLayerElements } from "./buildCodeLayerNodes";
import { GraphMiniMap } from "./GraphMiniMap";
import { scoreGraphSearchMatches } from "./graphSearch";
import {
  DEFAULT_CODE_LAYER_MAX_NODES,
  cullGraphToViewport,
  viewportToWorldBounds,
  type GraphViewportBounds,
} from "./graphViewport";
import {
  MAX_ANIMATED_EDGES,
  TIMELINE_AUTOPLAY_MS,
  bucketTimelineTicks,
  computeCrossHighlightSet,
  computeTimelineDiffStates,
  resolveTimelineDiffState,
  selectFlowAnimatedEdgeIds,
} from "./graphAtlasEffects";
import {
  computeHopDistances,
  computeIsometricPlaneOffset,
  type PlaneMode,
} from "./graphAtlasPhase2";

const nodeTypes = {
  projectRootNode: ProjectRootNode,
  actionNode: ActionNode,
  fileNode: FileNode,
  circleNode: CircleNode,
  codeNode: CodeNode,
  subsystemClusterNode: SubsystemClusterNode,
};

const edgeTypes = {
  causalEdge: CausalEdge,
};

export const KnoxGraphCanvas: React.FC = () => {
  const {
    actions,
    selectedAction,
    setSelectedAction,
    projects,
    selectedProject,
    setSelectedProject,
    getProjectForAction,
    recentProjects,
    currentOnly,
    setCurrentOnly,
    setActiveTab,
    refreshData,
    activeProjectScope,
    config,
    isLoading,
  } = useKnoxStore();

  const [actorFilter, setActorFilter] = useState<string>("all");
  const [typeFilter, setTypeFilter] = useState<string>("all");
  const [searchHighlight, setSearchHighlight] = useState<string>("");
  const [isSearchDropdownOpen, setIsSearchDropdownOpen] = useState<boolean>(false);
  const [activeResultIndex, setActiveResultIndex] = useState<number>(-1);
  const searchContainerRef = useRef<HTMLDivElement | null>(null);
  const hasInitialFitView = useRef<boolean>(false);
  const [showFileNodes, setShowFileNodes] = useState<boolean>(true);
  const [layerMode, setLayerMode] = useState<GraphLayerMode>("unified");
  const [expandedSubsystems, setExpandedSubsystems] = useState<Record<string, boolean>>({});
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [pinnedFocusNodeId, setPinnedFocusNodeId] = useState<string | null>(null);
  const [isTimelinePlaying, setIsTimelinePlaying] = useState<boolean>(false);
  const [baselineTimestamp, setBaselineTimestamp] = useState<number | null>(null);
  const [isCanvasVisible, setIsCanvasVisible] = useState<boolean>(true);
  const [planeMode, setPlaneMode] = useState<PlaneMode>("flat");
  const [showImpactRings, setShowImpactRings] = useState<boolean>(true);
  const reducedMotion = useReducedMotion();
  const {
    traceHighlight,
    setTraceHighlight,
    chatTraceRequest,
    clearChatTraceRequest,
  } = useKnoxStore();
  const [liveEvent, setLiveEvent] = useState<KnoxAction | null>(null);
  const seenActionIdsRef = useRef<Set<string> | null>(null);

  // Detect newly arrived actions during live background sync and pulse them briefly
  useEffect(() => {
    if (seenActionIdsRef.current === null) {
      seenActionIdsRef.current = new Set(actions.map((a) => a.id));
      return;
    }
    const prev = seenActionIdsRef.current;
    const newcomers = actions.filter((a) => !prev.has(a.id));
    seenActionIdsRef.current = new Set(actions.map((a) => a.id));
    if (newcomers.length === 0) return;

    const latest = newcomers[0];
    setLiveEvent(latest);
    const timer = window.setTimeout(() => {
      setLiveEvent((curr) => (curr?.id === latest.id ? null : curr));
    }, 4500);
    return () => window.clearTimeout(timer);
  }, [actions]);

  const handleSelectTraceNode = useCallback(
    (actionId: string) => {
      const target = actions.find((a) => a.id === actionId);
      if (target) {
        setSelectedAction(target);
      }
      if (rfRef.current) {
        void rfRef.current.fitView({
          nodes: [{ id: actionId }],
          padding: 0.6,
          maxZoom: 1.4,
          duration: reducedMotion ? 0 : 380,
        });
      }
    },
    [actions, setSelectedAction, reducedMotion]
  );

  // Replay reasoning hops requested from ChatPanel
  useEffect(() => {
    if (!chatTraceRequest || chatTraceRequest.steps.length === 0) return;
    const { steps, edges: reqEdges, autoPlay } = chatTraceRequest;

    const applyUpTo = (idx: number) => {
      const slice = steps.slice(0, idx + 1);
      const nodeIds = Array.from(new Set(slice.flatMap((s) => s.nodes_added)));
      const stepEdges = slice.flatMap((s) => s.edges_added);
      const edgeSource = stepEdges.length > 0 ? stepEdges : reqEdges;
      setTraceHighlight({
        nodeIds,
        headNodeId: nodeIds[nodeIds.length - 1] ?? null,
        edges: edgeSource.map((e) => ({
          source: e.from_id,
          target: e.to_id,
          provenance: e.provenance ?? undefined,
          edgeType: e.edge_type,
          category: e.category,
        })),
        isActive: true,
      });
    };

    if (!autoPlay || steps.length <= 1) {
      applyUpTo(steps.length - 1);
      return;
    }

    let stepIdx = 0;
    applyUpTo(0);
    const timer = window.setInterval(() => {
      stepIdx += 1;
      if (stepIdx >= steps.length) {
        window.clearInterval(timer);
        return;
      }
      applyUpTo(stepIdx);
    }, 850);

    return () => {
      window.clearInterval(timer);
    };
  }, [chatTraceRequest, setTraceHighlight, clearChatTraceRequest]);

  // Smoothly focus camera on the current hop while path replay is active
  useEffect(() => {
    if (!traceHighlight.isActive || !traceHighlight.headNodeId || !rfRef.current) {
      return;
    }
    void rfRef.current.fitView({
      nodes: [{ id: traceHighlight.headNodeId }],
      padding: 0.7,
      maxZoom: 1.35,
      duration: reducedMotion ? 0 : 420,
    });
  }, [traceHighlight.isActive, traceHighlight.headNodeId, reducedMotion]);
  const sortedActionTimestamps = useMemo(() => {
    const stamps = actions
      .map((a) => Date.parse(a.timestamp))
      .filter((t) => Number.isFinite(t));
    return Array.from(new Set(stamps)).sort((a, b) => a - b);
  }, [actions]);
  const timeBounds = useMemo(() => {
    if (sortedActionTimestamps.length === 0) {
      const now = Date.now();
      return { min: now - 86_400_000, max: now };
    }
    return {
      min: sortedActionTimestamps[0],
      max: sortedActionTimestamps[sortedActionTimestamps.length - 1],
    };
  }, [sortedActionTimestamps]);
  const scrubberTicks = useMemo(
    () => bucketTimelineTicks(sortedActionTimestamps, timeBounds.min, timeBounds.max, 24),
    [sortedActionTimestamps, timeBounds.min, timeBounds.max]
  );
  const [asOfTimestamp, setAsOfTimestamp] = useState<number>(() => Date.now());
  const asOfTimestampRef = useRef(asOfTimestamp);
  asOfTimestampRef.current = asOfTimestamp;
  const reducedMotionRef = useRef(reducedMotion);
  reducedMotionRef.current = reducedMotion;
  useEffect(() => {
    setAsOfTimestamp((prev) => (prev < timeBounds.min || prev < timeBounds.max ? timeBounds.max : prev));
  }, [timeBounds.min, timeBounds.max]);
  // Track tab visibility so autoplay pauses cleanly when hidden
  useEffect(() => {
    if (typeof document === "undefined") return;
    const onVis = () => setIsCanvasVisible(!document.hidden);
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);
  // Atlas-style timeline replay autoplay (1450ms per distinct timestamp step)
  useEffect(() => {
    if (!isTimelinePlaying || !isCanvasVisible || sortedActionTimestamps.length <= 1) {
      return;
    }
    const timer = window.setInterval(() => {
      const nextIdx = sortedActionTimestamps.findIndex((t) => t > asOfTimestampRef.current);
      if (nextIdx === -1) {
        setIsTimelinePlaying(false);
        setAsOfTimestamp(timeBounds.max);
      } else {
        setAsOfTimestamp(sortedActionTimestamps[nextIdx]);
      }
    }, TIMELINE_AUTOPLAY_MS);
    return () => window.clearInterval(timer);
  }, [isTimelinePlaying, isCanvasVisible, sortedActionTimestamps, timeBounds.max]);
  const handleToggleTimelinePlay = useCallback(() => {
    if (isTimelinePlaying) {
      setIsTimelinePlaying(false);
      return;
    }
    if (sortedActionTimestamps.length <= 1) return;
    if (asOfTimestamp >= timeBounds.max) {
      setAsOfTimestamp(sortedActionTimestamps[0]);
    }
    setIsTimelinePlaying(true);
  }, [isTimelinePlaying, sortedActionTimestamps, asOfTimestamp, timeBounds.max]);
  const handleJumpTimelineLatest = useCallback(() => {
    setIsTimelinePlaying(false);
    setAsOfTimestamp(timeBounds.max);
  }, [timeBounds.max]);
  const handleToggleBaseline = useCallback(() => {
    setBaselineTimestamp((prev) => (prev === null ? asOfTimestamp : null));
  }, [asOfTimestamp]);
  const handleTimelineScrub = useCallback((next: number) => {
    setIsTimelinePlaying(false);
    setAsOfTimestamp(next);
  }, []);
  const handleToggleSubsystem = useCallback((name: string) => {
    setExpandedSubsystems((prev) => ({ ...prev, [name]: !(prev[name] ?? false) }));
  }, []);
  const [buildError, setBuildError] = useState<string | null>(null);
  const [liveCodeLayer, setLiveCodeLayer] = useState<CodeLayerSnapshot | null>(null);
  useEffect(() => {
    let cancelled = false;
    const repoPath = selectedProject?.path ?? null;
    KnoxAPI.getCodeLayerGraph(null, repoPath, DEFAULT_CODE_LAYER_MAX_NODES)
      .then((snap) => {
        if (!cancelled) {
          setLiveCodeLayer(snap);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setLiveCodeLayer(null);
          console.warn("Code Layer snapshot unavailable, falling back to action file links:", err);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [selectedProject?.path, actions.length]);
  const [showLegend, setShowLegend] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem("knox_graph_show_legend");
      if (saved !== null) return saved === "true";
    } catch (err) {
      warnGraphStorage("read show_legend", err);
    }
    return true;
  });
  const [showMinimap, setShowMinimap] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem("knox_graph_show_minimap");
      if (saved !== null) return saved === "true";
    } catch (err) {
      warnGraphStorage("read show_minimap", err);
    }
    return true;
  });
  const handleToggleLegend = () => {
    setShowLegend((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("knox_graph_show_legend", String(next));
      } catch (err) {
        warnGraphStorage("write show_legend", err);
      }
      return next;
    });
  };
  const handleToggleMinimap = () => {
    setShowMinimap((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("knox_graph_show_minimap", String(next));
      } catch (err) {
        warnGraphStorage("write show_minimap", err);
      }
      return next;
    });
  };
  const rfRef = useRef<ReactFlowInstance | null>(null);
  const [viewportBounds, setViewportBounds] = useState<GraphViewportBounds | null>(null);
  const syncViewportBounds = useCallback(
    (viewport: { x: number; y: number; zoom: number }) => {
      const el = flowWrapRef.current;
      if (!el) return;
      setViewportBounds(viewportToWorldBounds(viewport, el.clientWidth, el.clientHeight));
    },
    []
  );
  // Store selectors are recreated per render; hold them in refs so the
  // graph rebuild effect only runs when the graph content actually changes.
  const getProjectForActionRef = useRef(getProjectForAction);
  const [isFiltersOpen, setIsFiltersOpen] = useState<boolean>(false);
  const [isLayoutOpen, setIsLayoutOpen] = useState<boolean>(false);
  const toolbarContainerRef = useRef<HTMLDivElement | null>(null);
  // Guards the rebuild effect: React Flow state changes (physics commits,
  // hover, selection) must not re-run the layout and throw positions away.
  const lastBuildSigRef = useRef<string>("")

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (
        (isFiltersOpen || isLayoutOpen) &&
        toolbarContainerRef.current &&
        !toolbarContainerRef.current.contains(e.target as unknown as globalThis.Node)
      ) {
        setIsFiltersOpen(false);
        setIsLayoutOpen(false);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && (isFiltersOpen || isLayoutOpen)) {
        setIsFiltersOpen(false);
        setIsLayoutOpen(false);
      }
    };

    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isFiltersOpen, isLayoutOpen]);

  useEffect(() => {
    getProjectForActionRef.current = getProjectForAction;
  }, [getProjectForAction]);

  type ViewMode = "cards" | "cosmos";
  const [viewMode, setViewMode] = useState<ViewMode>(() => {
    try {
      const saved = localStorage.getItem("knox_graph_view_mode");
      if (saved === "cosmos" || saved === "cards") return saved;
    } catch (err) {
      warnGraphStorage("read view_mode", err);
    }
    return "cards";
  });

  const [livePhysics, setLivePhysics] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem("knox_graph_live_physics");
      if (saved !== null) return saved === "true";
    } catch (err) {
      warnGraphStorage("read live_physics", err);
    }
    return true;
  });

  const handleToggleViewMode = (mode: ViewMode) => {
    setViewMode(mode);
    try {
      localStorage.setItem("knox_graph_view_mode", mode);
    } catch (err) {
      warnGraphStorage("write view_mode", err);
    }
    if (mode === "cosmos" && !livePhysics) {
      setLivePhysics(true);
      try {
        localStorage.setItem("knox_graph_live_physics", "true");
      } catch (err) {
        warnGraphStorage("write live_physics", err);
      }
    }
  };

  const handleTogglePhysics = () => {
    setLivePhysics((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("knox_graph_live_physics", String(next));
      } catch (err) {
        warnGraphStorage("write live_physics", err);
      }
      return next;
    });
  };

  const { layoutEngine, setLayoutEngine, isLayouting, applyLayout } =
    useGraphLayout();

  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);

  const flowWrapRef = useRef<HTMLDivElement | null>(null);

  const clientToWorld = useCallback(
    (clientX: number, clientY: number) => {
      const instance = rfRef.current;
      const wrap = flowWrapRef.current;
      if (!instance || !wrap) return null;
      const rect = wrap.getBoundingClientRect();
      if (
        clientX < rect.left ||
        clientX > rect.right ||
        clientY < rect.top ||
        clientY > rect.bottom
      ) {
        return null;
      }
      return instance.screenToFlowPosition({ x: clientX, y: clientY });
    },
    []
  );

  const {
    isRunning: isPhysicsRunning,
    reheat,
    onNodeDragStart,
    onNodeDrag,
    onNodeDragStop,
  } = useLivePhysics({
    enabled: livePhysics,
    nodes,
    edges,
    setNodes,
    chargeStrength: viewMode === "cosmos" ? -340 : -450,
    linkDistance: viewMode === "cosmos" ? 110 : 180,
    collisionPadding: viewMode === "cosmos" ? 22 : 35,
    containerRef: flowWrapRef,
    clientToWorld: planeMode === "flat" ? clientToWorld : undefined,
  });

  // Keep authoritative un-offset coordinates in `nodes` and physics simulation
  // when dragging nodes inside `exploded` mode (displayNodes adds ±180px).
  const nodesRef = useRef(nodes);
  nodesRef.current = nodes;
  const stripPlaneOffsetFromNode = useCallback(
    (node: Node): Node => {
      if (planeMode !== "exploded") return node;
      const yOffset = computeIsometricPlaneOffset(
        node.type,
        node.data as Record<string, unknown>,
        planeMode
      );
      if (!yOffset) return node;
      return {
        ...node,
        position: { x: node.position.x, y: node.position.y - yOffset },
      };
    },
    [planeMode]
  );
  const handleNodesChange = useCallback(
    (changes: NodeChange<Node>[]) => {
      if (planeMode !== "exploded") {
        onNodesChange(changes);
        return;
      }
      const nodeById = new Map(nodesRef.current.map((n) => [n.id, n]));
      const adjusted = changes.map((change) => {
        if (change.type !== "position") return change;
        const target = nodeById.get(change.id);
        if (!target) return change;
        const yOffset = computeIsometricPlaneOffset(
          target.type,
          target.data as Record<string, unknown>,
          planeMode
        );
        if (!yOffset) return change;
        return {
          ...change,
          ...(change.position
            ? { position: { x: change.position.x, y: change.position.y - yOffset } }
            : {}),
          ...(change.positionAbsolute
            ? {
                positionAbsolute: {
                  x: change.positionAbsolute.x,
                  y: change.positionAbsolute.y - yOffset,
                },
              }
            : {}),
        };
      });
      onNodesChange(adjusted);
    },
    [planeMode, onNodesChange]
  );
  const handleNodeDragStart = useCallback(
    (event: unknown, node: Node) => {
      onNodeDragStart(event, stripPlaneOffsetFromNode(node));
    },
    [onNodeDragStart, stripPlaneOffsetFromNode]
  );
  const handleNodeDrag = useCallback(
    (event: unknown, node: Node) => {
      onNodeDrag(event, stripPlaneOffsetFromNode(node));
    },
    [onNodeDrag, stripPlaneOffsetFromNode]
  );
  const handleNodeDragStop = useCallback(
    (event: unknown, node: Node) => {
      onNodeDragStop(event, stripPlaneOffsetFromNode(node));
    },
    [onNodeDragStop, stripPlaneOffsetFromNode]
  );

  const availableActors = useMemo(() => {
    const set = new Set<string>();
    actions.forEach((a) => {
      if (a.actor) set.add(a.actor);
    });
    return Array.from(set).sort();
  }, [actions]);

  const availableTypes = useMemo(() => {
    const set = new Set<string>();
    actions.forEach((a) => {
      if (a.action_type) set.add(a.action_type);
    });
    return Array.from(set).sort();
  }, [actions]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (
        searchContainerRef.current &&
        !searchContainerRef.current.contains(e.target as unknown as globalThis.Node)
      ) {
        setIsSearchDropdownOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const searchMatches = useMemo(
    () => scoreGraphSearchMatches(actions, searchHighlight),
    [actions, searchHighlight]
  );

  const handleSelectSearchResult = useCallback(
    (action: KnoxAction) => {
      if (actorFilter !== "all" && action.actor.toLowerCase() !== actorFilter.toLowerCase()) {
        setActorFilter("all");
      }
      if (typeFilter !== "all" && action.action_type.toLowerCase() !== typeFilter.toLowerCase()) {
        setTypeFilter("all");
      }
      if (currentOnly && !action.is_current) {
        setCurrentOnly(false);
      }

      setSelectedAction(action);
      setIsSearchDropdownOpen(false);

      requestAnimationFrame(() => {
        const targetNode = rfRef.current?.getNode(action.id);
        if (targetNode) {
          const width = targetNode.measured?.width ?? 240;
          const height = targetNode.measured?.height ?? 120;
          rfRef.current?.setCenter(
            targetNode.position.x + width / 2,
            targetNode.position.y + height / 2,
            { zoom: 1.35, duration: reducedMotion ? 0 : 600 }
          );
        }
      });
    },
    [actorFilter, typeFilter, currentOnly, setCurrentOnly, setSelectedAction, reducedMotion]
  );

  const activeFilterCount = useMemo(() => {
    let n = 0;
    if (actorFilter !== "all") n++;
    if (typeFilter !== "all") n++;
    if (searchHighlight.trim()) n++;
    if (!currentOnly) n++;
    if (!showFileNodes) n++;
    return n;
  }, [actorFilter, typeFilter, searchHighlight, currentOnly, showFileNodes]);

  useEffect(() => {
    let isCancelled = false;

    const buildAndLayoutGraph = async () => {
      const buildSig = [
        viewMode,
        layerMode,
        liveCodeLayer
          ? `${liveCodeLayer.files.length}:${liveCodeLayer.symbols.length}:${liveCodeLayer.code_edges.length}:${liveCodeLayer.bridge_edges.length}`
          : "none",
        Object.entries(expandedSubsystems)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, v]) => `${k}:${v ? 1 : 0}`)
          .join(","),
        layoutEngine,
        actorFilter,
        typeFilter,
        currentOnly,
        showFileNodes,
        searchHighlight,
        selectedAction?.id ?? "",
        actions.map((a) => `${a.id}:${a.is_current ? 1 : 0}`).join(","),
        projects.map((proj) => proj.id).join(","),
      ].join("::");
      if (lastBuildSigRef.current === buildSig) return;

      const rawNodes: Node[] = [];
      const rawEdges: Edge[] = [];

      // Keep the canvas clear behind the "Empty knowledge graph" state when no actions exist.
      if (actions.length === 0) {
        if (!isCancelled) {
          setNodes([]);
          setEdges([]);
          lastBuildSigRef.current = buildSig;
        }
        return;
      }

      const isActionFaded = (a: KnoxAction): boolean => !a.is_current;

      const filteredActions = actions.filter((a) => {
        if (
          actorFilter !== "all" &&
          normalizeActor(a.actor) !== normalizeActor(actorFilter)
        )
          return false;
        if (
          typeFilter !== "all" &&
          normalizeActionType(a.action_type) !== normalizeActionType(typeFilter)
        )
          return false;
        return true;
      });
      const fadedActionIds = new Set(
        filteredActions.filter(isActionFaded).map((a) => a.id)
      );

      // Global DB root node
      const globalDbPath = config?.kg_path || "~/.knox/knox.db";
      const globalNodeId = "root-global-db";

      const rawProjects: Project[] = scopedProjectsForGraph(
        projects ?? [],
        recentProjects ?? [],
        activeProjectScope
      );
      const activeProjects: Project[] =
        rawProjects.length > 0
          ? rawProjects
          : [
              {
                id: "global-unscoped",
                name: "Global Knowledge Graph",
                path: globalDbPath,
                created_at: new Date().toISOString(),
              },
            ];

      // 2. Add Global Knowledge Graph Top Anchor Node
      const allFileSet = new Set<string>();
      filteredActions.forEach((a) => a.files?.forEach((f) => allFileSet.add(f)));

      if (viewMode === "cosmos") {
        rawNodes.push({
          id: globalNodeId,
          type: "circleNode",
          position: { x: 0, y: 0 },
          data: {
            kind: "project",
            title: "Global KG",
            subtitle: "Global Graph Root",
            actionCount: filteredActions.length,
            fileCount: allFileSet.size,
          },
        });
      } else {
        rawNodes.push({
          id: globalNodeId,
          type: "projectRootNode",
          position: { x: 0, y: 0 },
          data: {
            name: "Global Knowledge Graph",
            path: globalDbPath,
            isGlobal: true,
            actionCount: filteredActions.length,
            fileCount: allFileSet.size,
          },
        });
      }

      // 3. Partition actions into their respective projects
      const projectActionMap = new Map<string, KnoxAction[]>();
      activeProjects.forEach((p) => projectActionMap.set(p.path, []));

      filteredActions.forEach((action) => {
        const ownerProj = getProjectForActionRef.current(action);
        const targetProj =
          ownerProj && projectActionMap.has(ownerProj.path)
            ? ownerProj
            : activeProjects[0];
        const list = projectActionMap.get(targetProj.path);
        if (list) {
          list.push(action);
        } else {
          projectActionMap.set(targetProj.path, [action]);
        }
      });

      const lowerSearch = searchHighlight.trim().toLowerCase();

      // 4. For each active project, create Project Folder Node & Sub-KG
      activeProjects.forEach((proj) => {
        const projNodeId = `project:${proj.path}`;
        const projActions = projectActionMap.get(proj.path) || [];
        const projActionIds = new Set(projActions.map((a) => a.id));

        // Skip empty projects that have no actions unless explicitly focused or sole project
        if (
          projActions.length === 0 &&
          !activeProjectScope &&
          activeProjects.length > 1 &&
          proj.name !== "Knox"
        ) {
          return;
        }

        // Calculate files for this project
        const projFileCounts = new Map<string, number>();
        projActions.forEach((a) => {
          a.files?.forEach((f) => {
            projFileCounts.set(f, (projFileCounts.get(f) || 0) + 1);
          });
        });

        // Add Project Folder Node
        if (viewMode === "cosmos") {
          rawNodes.push({
            id: projNodeId,
            type: "circleNode",
            position: { x: 0, y: 0 },
            data: {
              kind: "project",
              title: proj.name,
              subtitle: `${projActions.length} actions`,
              project: proj,
              isSelected: selectedProject?.path === proj.path,
            },
          });
        } else {
          rawNodes.push({
            id: projNodeId,
            type: "projectRootNode",
            position: { x: 0, y: 0 },
            data: {
              name: proj.name,
              path: proj.path,
              isGlobal: false,
              actionCount: projActions.length,
              fileCount: projFileCounts.size,
              project: proj,
              isSelected: selectedProject?.path === proj.path,
            },
          });
        }

        // Directed Edge: Global DB -> Project Folder Branch
        rawEdges.push({
          id: `proj-edge-${globalNodeId}->${projNodeId}`,
          source: globalNodeId,
          target: projNodeId,
          type: "causalEdge",
          data: { relation: "project" },
          markerEnd: GRAPH_MARKERS.project,
        });

        if (showFileNodes && layerMode !== "decision") {
          appendCodeLayerElements(rawNodes, rawEdges, {
            proj,
            projNodeId,
            projActions,
            projFileCounts,
            liveCodeLayer,
            expandedSubsystems,
            onToggleSubsystem: handleToggleSubsystem,
            viewMode,
            layerMode,
            fadedActionIds,
          });
        }

        if (layerMode !== "code") projActions.forEach((action) => {
          const isHighlighted =
            lowerSearch.length > 0 &&
            (action.summary.toLowerCase().includes(lowerSearch) ||
              action.actor.toLowerCase().includes(lowerSearch) ||
              action.action_type.toLowerCase().includes(lowerSearch) ||
              (action.files &&
                action.files.some((f) => f.toLowerCase().includes(lowerSearch))) ||
              (action.tags &&
                action.tags.some((t) => t.toLowerCase().includes(lowerSearch))) ||
              (action.symbols &&
                action.symbols.some((s) => s.toLowerCase().includes(lowerSearch))) ||
              (action.rationale &&
                action.rationale.toLowerCase().includes(lowerSearch)));

          const isDimmed = lowerSearch.length > 0 && !isHighlighted;
          const isFaded = fadedActionIds.has(action.id);
          const nodeStyle = isFaded ? { opacity: 0.35 } : undefined;

          if (viewMode === "cosmos") {
            rawNodes.push({
              id: action.id,
              type: "circleNode",
              position: { x: 0, y: 0 },
              style: nodeStyle,
              data: {
                kind: "action",
                title: action.summary,
                subtitle: `${action.actor} • ${action.action_type}`,
                action,
                selected: selectedAction?.id === action.id,
                isHighlighted,
                isDimmed,
              },
            });
          } else {
            rawNodes.push({
              id: action.id,
              type: "actionNode",
              position: { x: 0, y: 0 },
              style: nodeStyle,
              data: {
                action,
                selected: selectedAction?.id === action.id,
                isHighlighted,
                isDimmed,
              },
            });
          }

          // Causal edge to parent or Project Root
          if (action.parent_action_id && projActionIds.has(action.parent_action_id)) {
            const edgeFaded = isFaded || fadedActionIds.has(action.parent_action_id);
            rawEdges.push({
              id: `edge-${action.parent_action_id}->${action.id}`,
              source: action.parent_action_id,
              target: action.id,
              type: "causalEdge",
              style: edgeFaded ? { opacity: 0.35, strokeDasharray: "4 3" } : undefined,
              className: edgeFaded
                ? "opacity-35 [&_.react-flow__edge-path]:[stroke-dasharray:4_3]!"
                : undefined,
              data: { relation: "follows" },
              markerEnd: GRAPH_MARKERS.follows,
            });
          } else {
            // Action has no parent in this project: anchor to Project Root ("origin")
            rawEdges.push({
              id: `origin-${projNodeId}->${action.id}`,
              source: projNodeId,
              target: action.id,
              type: "causalEdge",
              style: isFaded ? { opacity: 0.35, strokeDasharray: "4 3" } : undefined,
              className: isFaded
                ? "opacity-35 [&_.react-flow__edge-path]:[stroke-dasharray:4_3]!"
                : undefined,
              data: { relation: "origin" },
              markerEnd: GRAPH_MARKERS.origin,
            });
          }

          // Edge for supersede (always dashed & faded to mark superseded link)
          if (action.supersedes && projActionIds.has(action.supersedes)) {
            rawEdges.push({
              id: `sup-${action.id}->${action.supersedes}`,
              source: action.id,
              target: action.supersedes,
              type: "causalEdge",
              style: { opacity: 0.35, strokeDasharray: "4 3" },
              className: "opacity-35 [&_.react-flow__edge-path]:[stroke-dasharray:4_3]!",
              data: { relation: "supersedes" },
              markerEnd: GRAPH_MARKERS.supersedes,
            });
          }

          // Semantic Relations (depends_on, implements, verifies, relates_to, reverts)
          if (action.relations && action.relations.length > 0) {
            action.relations.forEach((rel) => {
              const targetId = rel.target_id;
              const edgeFaded =
                isFaded ||
                fadedActionIds.has(targetId) ||
                rel.relation_type.toLowerCase() === "supersedes";
              rawEdges.push({
                id: `rel-${action.id}->${targetId}:${rel.relation_type}`,
                source: action.id,
                target: targetId,
                type: "causalEdge",
                style: edgeFaded ? { opacity: 0.35, strokeDasharray: "4 3" } : undefined,
                className: edgeFaded
                  ? "opacity-35 [&_.react-flow__edge-path]:[stroke-dasharray:4_3]!"
                  : undefined,
                data: { relation: rel.relation_type },
                markerEnd:
                  (GRAPH_MARKERS as Record<string, any>)[rel.relation_type] ||
                  GRAPH_MARKERS.follows,
              });
            });
          }
        });
      });

      const positioned = await applyLayout(rawNodes, rawEdges, layoutEngine);
      if (!isCancelled) {
        setNodes(withNodeDimensions(positioned));
        setEdges(rawEdges);
        // Recorded after the commit: a cancelled (StrictMode) first pass must
        // not block the pass that actually renders.
        lastBuildSigRef.current = buildSig;
        if (!hasInitialFitView.current) {
          requestAnimationFrame(() => {
            if (!isCancelled) {
              rfRef.current?.fitView({ padding: 0.18, duration: reducedMotionRef.current ? 0 : 250 });
              hasInitialFitView.current = true;
            }
          });
        }
      }
    };

    buildAndLayoutGraph()
      .then(() => {
        if (!isCancelled) setBuildError(null);
      })
      .catch((err) => {
        console.error("[KnoxGraphCanvas] Failed to build graph:", err);
        if (!isCancelled) {
          setBuildError(err instanceof Error ? err.message : String(err));
        }
      });

    return () => {
      isCancelled = true;
      lastBuildSigRef.current = "";
    };
  }, [
    actions,
    activeProjectScope,
    projects,
    selectedProject?.path,
    recentProjects,
    config?.kg_path,
    currentOnly,
    actorFilter,
    typeFilter,
    searchHighlight,
    showFileNodes,
    layerMode,
    liveCodeLayer,
    expandedSubsystems,
    handleToggleSubsystem,
    layoutEngine,
    applyLayout,
    setNodes,
    setEdges,
    viewMode,
  ]);

  const onNodeClick = useCallback(
    (_: React.MouseEvent, node: Node) => {
      if (node.type === "actionNode") {
        const action = (node.data as { action: KnoxAction }).action;
        setPinnedFocusNodeId(null);
        setSelectedAction(action);
      } else if (node.type === "codeNode") {
        // Click a code node to pin its cross-layer bridges & connected decisions
        setSelectedAction(null);
        setPinnedFocusNodeId((prev) => (prev === node.id ? null : node.id));
      } else if (node.type === "circleNode") {
        const cData = node.data as CircleNodeData;
        if (cData.kind === "action" && cData.action) {
          setPinnedFocusNodeId(null);
          setSelectedAction(cData.action);
        } else if (cData.kind === "file") {
          setSelectedAction(null);
          setPinnedFocusNodeId((prev) => (prev === node.id ? null : node.id));
        } else if (cData.kind === "project") {
          const proj = (cData as Record<string, unknown>).project as Project | undefined;
          if (proj) setSelectedProject(proj);
        }
      } else if (node.type === "projectRootNode") {
        const pData = node.data as { isGlobal?: boolean; project?: Project };
        if (!pData.isGlobal && pData.project) {
          setSelectedProject(pData.project);
        }
      }
    },
    [setSelectedAction, setSelectedProject]
  );

  const onNodeMouseEnter = useCallback((_: React.MouseEvent, node: Node) => {
    setHoveredNodeId(node.id);
  }, []);

  const onNodeMouseLeave = useCallback(() => {
    setHoveredNodeId(null);
  }, []);

  const onPaneClick = useCallback(() => {
    setSelectedAction(null);
    setPinnedFocusNodeId(null);
    setHoveredNodeId(null);
  }, [setSelectedAction]);

  const handleResetFilters = useCallback(() => {
    setActorFilter("all");
    setTypeFilter("all");
    setSearchHighlight("");
    setCurrentOnly(true);
    setShowFileNodes(true);
    setPinnedFocusNodeId(null);
    setBaselineTimestamp(null);
  }, [setCurrentOnly]);

  const handleFitView = useCallback(() => {
    rfRef.current?.fitView({ padding: 0.18, duration: reducedMotion ? 0 : 200 });
  }, [reducedMotion]);

  const handleRelayout = useCallback(() => {
    void (async () => {
      if (nodes.length === 0) return;
      const positioned = await applyLayout(nodes, edges, layoutEngine);
      setNodes(withNodeDimensions(positioned));
      requestAnimationFrame(() =>
        rfRef.current?.fitView({ padding: 0.18, duration: reducedMotion ? 0 : 200 })
      );
    })();
  }, [applyLayout, nodes, edges, layoutEngine, setNodes, reducedMotion]);

  const actionNodeCount = nodes.filter((n) => n.type === "actionNode").length;
  const fileNodeCount = nodes.filter((n) => n.type === "fileNode" || n.type === "codeNode").length;

  const hopIndexByNode = useMemo(() => {
    const map = new Map<string, number>();
    if (chatTraceRequest && chatTraceRequest.steps.length > 0) {
      for (const step of chatTraceRequest.steps) {
        for (const nid of step.nodes_added) {
          if (!map.has(nid)) map.set(nid, step.hop);
        }
      }
    } else if (traceHighlight.isActive) {
      traceHighlight.nodeIds.forEach((nid, idx) => map.set(nid, idx));
    }
    return map;
  }, [chatTraceRequest, traceHighlight]);

  const focusCrossId = hoveredNodeId ?? pinnedFocusNodeId ?? selectedAction?.id ?? null;
  const crossHighlight = useMemo(
    () => computeCrossHighlightSet(focusCrossId, edges),
    [focusCrossId, edges]
  );
  const timelineDiffMap = useMemo(
    () => computeTimelineDiffStates(actions, baselineTimestamp, asOfTimestamp),
    [actions, baselineTimestamp, asOfTimestamp]
  );
  const afterAsOfActionIds = useMemo(() => {
    const ids = new Set<string>();
    for (const a of actions) {
      const ts = Date.parse(a.timestamp);
      if (Number.isFinite(ts) && ts > asOfTimestamp) {
        ids.add(a.id);
      }
    }
    return ids;
  }, [actions, asOfTimestamp]);
  const impactFocusId = pinnedFocusNodeId ?? traceHighlight.headNodeId ?? selectedAction?.id ?? null;
  const impactDistances = useMemo(
    () => (showImpactRings ? computeHopDistances(impactFocusId, edges, 3) : new Map<string, number>()),
    [showImpactRings, impactFocusId, edges]
  );
  const impactHopCounts = useMemo(() => {
    const counts: Record<number, number> = { 1: 0, 2: 0, 3: 0 };
    for (const hop of impactDistances.values()) {
      if (hop >= 1 && hop <= 3) {
        counts[hop] = (counts[hop] ?? 0) + 1;
      }
    }
    return counts;
  }, [impactDistances]);

  const displayNodes = useMemo(() => {
    const hasTrace = traceHighlight.isActive || traceHighlight.nodeIds.length > 0;
    const hasCross = crossHighlight.hotNodeIds.size > 0 && !hasTrace;
    const hasDiff = timelineDiffMap.size > 0;
    const hasExplode = planeMode === "exploded";
    const hasFuture = afterAsOfActionIds.size > 0;
    if (!hasTrace && !hasCross && !hasDiff && !pinnedFocusNodeId && !hasExplode && !hasFuture) {
      return nodes;
    }
    const activeTraceSet = new Set(traceHighlight.nodeIds);
    let anyChanged = false;
    const nextNodes = nodes.map((node) => {
      const isTraceHi = activeTraceSet.has(node.id);
      const isCrossHot = hasCross && crossHighlight.hotNodeIds.has(node.id);
      const isAtlasDimmed =
        hasCross && (hoveredNodeId !== null || pinnedFocusNodeId !== null) && !isCrossHot;
      const isPinned = node.id === pinnedFocusNodeId;
      const diffState = resolveTimelineDiffState(
        timelineDiffMap,
        node.id,
        node.data as Record<string, unknown>
      );
      const isAfterAsOf = afterAsOfActionIds.has(node.id);

      const traceCls = isTraceHi
        ? "knox-trace-active"
        : traceHighlight.isActive
          ? "knox-trace-dim"
          : "";
      const crossCls = isCrossHot
        ? "knox-atlas-hover-active"
        : isAtlasDimmed
          ? "knox-atlas-dim"
          : "";
      const nextClass = [node.className, traceCls, crossCls]
        .filter(Boolean)
        .join(" ")
        .trim();

      const yOffset = hasExplode
        ? computeIsometricPlaneOffset(node.type, node.data as Record<string, unknown>, planeMode)
        : 0;
      const nextY = node.position.y + yOffset;
      const hopIndex = isTraceHi ? hopIndexByNode.get(node.id) : undefined;

      const prevData = node.data as Record<string, unknown>;
      const actionIsCurrent =
        node.type === "actionNode" || node.type === "circleNode"
          ? (prevData.action as KnoxAction | undefined)?.is_current ?? true
          : true;
      const targetOpacity = isAfterAsOf || !actionIsCurrent ? 0.35 : undefined;
      const prevOpacity = node.style?.opacity;

      const classChanged = nextClass !== (node.className ?? "");
      const posChanged = nextY !== node.position.y;
      const styleChanged =
        (node.type === "actionNode" ||
          (node.type === "circleNode" && prevData.kind === "action")) &&
        prevOpacity !== targetOpacity;
      const dataChanged =
        prevData.isHoverHot !== isCrossHot ||
        prevData.isAtlasDimmed !== isAtlasDimmed ||
        prevData.isPinned !== isPinned ||
        (prevData.diffState ?? null) !== diffState ||
        (node.type === "actionNode" && prevData.hopIndex !== hopIndex);

      if (!classChanged && !posChanged && !styleChanged && !dataChanged) {
        return node;
      }
      anyChanged = true;

      const nextStyle = styleChanged
        ? targetOpacity === undefined
          ? node.style
            ? { ...node.style, opacity: undefined }
            : undefined
          : { ...node.style, opacity: targetOpacity }
        : node.style;

      return {
        ...node,
        position: posChanged ? { x: node.position.x, y: nextY } : node.position,
        className: nextClass,
        ...(styleChanged ? { style: nextStyle } : {}),
        data: dataChanged
          ? {
              ...node.data,
              ...(node.type === "actionNode" ? { hopIndex } : {}),
              isHoverHot: isCrossHot,
              isAtlasDimmed,
              isPinned,
              diffState,
            }
          : node.data,
      };
    });
    return anyChanged ? nextNodes : nodes;
  }, [
    nodes,
    traceHighlight,
    hopIndexByNode,
    crossHighlight,
    hoveredNodeId,
    pinnedFocusNodeId,
    timelineDiffMap,
    afterAsOfActionIds,
    planeMode,
  ]);

  const impactCenterWorld = useMemo(() => {
    if (!showImpactRings || !impactFocusId) return null;
    const node = displayNodes.find((n) => n.id === impactFocusId);
    if (!node) return null;
    const w = node.measured?.width ?? node.width ?? 220;
    const h = node.measured?.height ?? node.height ?? 110;
    return { x: node.position.x + w / 2, y: node.position.y + h / 2 };
  }, [showImpactRings, impactFocusId, displayNodes]);

  const displayEdges = useMemo(() => {
    const hasTrace = traceHighlight.isActive || traceHighlight.edges.length > 0;
    const hasCross = crossHighlight.hotEdgeIds.size > 0 && !hasTrace;
    const hasFuture = afterAsOfActionIds.size > 0;
    if (!hasTrace && !hasCross && !hasFuture) {
      return edges;
    }
    const pairMeta = new Map<
      string,
      { provenance?: string | null; category?: string | null }
    >();
    const traceEdgeIds: string[] = [];
    for (const pair of traceHighlight.edges) {
      const meta = { provenance: pair.provenance, category: pair.category };
      pairMeta.set(`${pair.source}->${pair.target}`, meta);
      pairMeta.set(`${pair.target}->${pair.source}`, meta);
    }
    if (hasTrace) {
      for (const edge of edges) {
        if (pairMeta.has(`${edge.source}->${edge.target}`)) {
          traceEdgeIds.push(edge.id);
        }
      }
    }
    const animatedEdgeIds = selectFlowAnimatedEdgeIds(
      traceEdgeIds,
      crossHighlight.hotEdgeIds,
      MAX_ANIMATED_EDGES
    );

    let anyChanged = false;
    const nextEdges = edges.map((edge) => {
      const key = `${edge.source}->${edge.target}`;
      const meta = pairMeta.get(key);
      const isHighlighted = Boolean(meta);
      const isDimmed = traceHighlight.isActive && !isHighlighted;
      const isHoverHot = hasCross && crossHighlight.hotEdgeIds.has(edge.id);
      const isAtlasDimmed =
        hasCross && (hoveredNodeId !== null || pinnedFocusNodeId !== null) && !isHoverHot;
      const allowFlowDots = !reducedMotion && isCanvasVisible && animatedEdgeIds.has(edge.id);
      const isFutureEdge =
        hasFuture &&
        (afterAsOfActionIds.has(edge.source) || afterAsOfActionIds.has(edge.target));
      const effectiveDimmed = isAtlasDimmed || isFutureEdge;

      const prevData = (edge.data ?? {}) as Record<string, unknown>;
      const nextProvenance = meta?.provenance ?? prevData.provenance;
      const nextCategory = meta?.category ?? prevData.category;

      const dataChanged =
        Boolean(prevData.highlighted) !== isHighlighted ||
        Boolean(prevData.dimmed) !== isDimmed ||
        Boolean(prevData.isHoverHot) !== isHoverHot ||
        Boolean(prevData.isAtlasDimmed) !== effectiveDimmed ||
        Boolean(prevData.allowFlowDots) !== allowFlowDots ||
        prevData.provenance !== nextProvenance ||
        prevData.category !== nextCategory;

      if (!dataChanged) return edge;
      anyChanged = true;

      return {
        ...edge,
        data: {
          ...edge.data,
          highlighted: isHighlighted,
          dimmed: isDimmed,
          isHoverHot,
          isAtlasDimmed: effectiveDimmed,
          allowFlowDots,
          ...(meta?.provenance ? { provenance: meta.provenance } : {}),
          ...(meta?.category ? { category: meta.category } : {}),
        },
      };
    });
    return anyChanged ? nextEdges : edges;
  }, [
    edges,
    traceHighlight,
    crossHighlight,
    hoveredNodeId,
    pinnedFocusNodeId,
    afterAsOfActionIds,
    reducedMotion,
    isCanvasVisible,
  ]);

  const renderedGraph = useMemo(() => {
    const pinnedIds = new Set<string>();
    if (selectedAction?.id) pinnedIds.add(selectedAction.id);
    if (pinnedFocusNodeId) pinnedIds.add(pinnedFocusNodeId);
    for (const id of traceHighlight.nodeIds) pinnedIds.add(id);
    return cullGraphToViewport(displayNodes, displayEdges, viewportBounds, { pinnedIds });
  }, [
    displayNodes,
    displayEdges,
    viewportBounds,
    selectedAction?.id,
    pinnedFocusNodeId,
    traceHighlight.nodeIds,
  ]);

  return (
    <div className="relative w-full h-full flex overflow-hidden select-none bg-background">
      <GraphToolbars
        toolbarContainerRef={toolbarContainerRef}
        searchContainerRef={searchContainerRef}
        isFiltersOpen={isFiltersOpen}
        setIsFiltersOpen={setIsFiltersOpen}
        activeFilterCount={activeFilterCount}
        handleResetFilters={handleResetFilters}
        actorFilter={actorFilter}
        setActorFilter={setActorFilter}
        availableActors={availableActors}
        typeFilter={typeFilter}
        setTypeFilter={setTypeFilter}
        availableTypes={availableTypes}
        currentOnly={currentOnly}
        setCurrentOnly={setCurrentOnly}
        showFileNodes={showFileNodes}
        setShowFileNodes={setShowFileNodes}
        isLayoutOpen={isLayoutOpen}
        setIsLayoutOpen={setIsLayoutOpen}
        layoutEngine={layoutEngine}
        setLayoutEngine={setLayoutEngine}
        viewMode={viewMode}
        handleToggleViewMode={handleToggleViewMode}
        livePhysics={livePhysics}
        isPhysicsRunning={isPhysicsRunning}
        handleTogglePhysics={handleTogglePhysics}
        reheat={reheat}
        handleFitView={handleFitView}
        handleRelayout={handleRelayout}
        isLayouting={isLayouting}
        nodesLength={nodes.length}
        showLegend={showLegend}
        handleToggleLegend={handleToggleLegend}
        showMinimap={showMinimap}
        handleToggleMinimap={handleToggleMinimap}
        planeMode={planeMode}
        onChangePlaneMode={setPlaneMode}
        showImpactRings={showImpactRings}
        onToggleImpactRings={() => setShowImpactRings((prev) => !prev)}
        searchHighlight={searchHighlight}
        setSearchHighlight={setSearchHighlight}
        isSearchDropdownOpen={isSearchDropdownOpen}
        setIsSearchDropdownOpen={setIsSearchDropdownOpen}
        activeResultIndex={activeResultIndex}
        setActiveResultIndex={setActiveResultIndex}
        searchMatches={searchMatches}
        handleSelectSearchResult={handleSelectSearchResult}
        isLoading={isLoading}
      />

      <GraphLegend
        showLegend={showLegend}
        onToggleLegend={handleToggleLegend}
        actionNodeCount={actionNodeCount}
        fileNodeCount={fileNodeCount}
        showFileNodes={showFileNodes}
        actionsLength={actions.length}
        obscured={isFiltersOpen || isLayoutOpen}
      />

      {/* Empty: no data */}
      {actions.length === 0 && !isLayouting && (
        <div className="absolute inset-0 z-10 flex items-center justify-center p-4 pointer-events-none">
          <div className="pointer-events-auto w-full max-w-sm">
            <EmptyState
              icon={<Network />}
              title="Empty knowledge graph"
              description="No actions recorded yet. Ingest a transcript or connect an agent via MCP to populate nodes and causal edges."
              action={
                <div className="flex items-center justify-center gap-2">
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => setActiveTab("ingest")}
                  >
                    <UploadCloud className="size-3.5" />
                    Ingest Transcript
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => refreshData()}
                  >
                    <RefreshCw className="size-3.5" />
                    Refresh
                  </Button>
                </div>
              }
            />
          </div>
        </div>
      )}

      {/* Graph build error banner */}
      {buildError && (
        <div className="absolute top-16 left-1/2 -translate-x-1/2 z-20">
          <div className="flex items-center gap-3 px-3 py-2 rounded-md bg-card border border-danger/50 text-xs shadow-sm">
            <span className="text-danger">Failed to build graph: {buildError}</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setBuildError(null);
                lastBuildSigRef.current = "";
                void refreshData();
              }}
            >
              <RefreshCw className="size-3" />
              Retry
            </Button>
          </div>
        </div>
      )}

      {/* Empty: filters hide everything */}
      {!buildError && actions.length > 0 && nodes.length === 0 && !isLayouting && (
        <div className="absolute top-16 left-1/2 -translate-x-1/2 z-10">
          <div className="flex items-center gap-3 px-3 py-2 rounded-md bg-card border border-warning/40 text-xs shadow-sm">
            <span className="text-foreground">
              No nodes match the current filters.
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleResetFilters}
            >
              <RotateCcw className="size-3" />
              Reset
            </Button>
          </div>
        </div>
      )}

      <div ref={flowWrapRef} className="relative flex-1 w-full h-full">
        <div
          className={`knox-plane-stage w-full h-full ${
            planeMode === "isometric"
              ? "knox-planes-isometric"
              : planeMode === "exploded"
                ? "knox-planes-exploded"
                : ""
          }`}
        >
        <ReactFlow
          nodes={renderedGraph.nodes}
          edges={renderedGraph.edges}
          onNodesChange={handleNodesChange}
          onEdgesChange={onEdgesChange}
          onNodeClick={onNodeClick}
          onNodeMouseEnter={onNodeMouseEnter}
          onNodeMouseLeave={onNodeMouseLeave}
          onPaneClick={onPaneClick}
          onNodeDragStart={handleNodeDragStart}
          onNodeDrag={handleNodeDrag}
          onNodeDragStop={handleNodeDragStop}
          onMoveEnd={(_event, viewport) => syncViewportBounds(viewport)}
          onInit={(instance) => {
            rfRef.current = instance;
            syncViewportBounds(instance.getViewport());
          }}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          onlyRenderVisibleElements
          fitView
          minZoom={0.05}
          maxZoom={4}
          deleteKeyCode={null}
          multiSelectionKeyCode={null}
        >
          <Background
            variant={BackgroundVariant.Dots}
            color="var(--border)"
            gap={20}
            size={1}
          />
          <ImpactRadiusOverlay
            visible={showImpactRings && impactCenterWorld !== null}
            centerWorld={impactCenterWorld}
            reachCount={Math.max(0, impactDistances.size - 1)}
            hopCounts={impactHopCounts}
            maxHops={3}
          />
          <Controls
            position="bottom-left"
            showInteractive={false}
            className="!shadow-sm !m-0 !bottom-3 !left-3"
          />
          <GraphMiniMap visible={showMinimap && nodes.length > 0} />
        </ReactFlow>
        </div>
        <div
          className={`pointer-events-none absolute bottom-3 z-20 flex flex-col items-center gap-2 ${
            showMinimap && nodes.length > 0
              ? "left-[56px] right-[200px]"
              : "left-[56px] right-[16px]"
          }`}
        >
          <div className="pointer-events-auto">
            <GraphPhysicsControls
              nodesCount={nodes.length}
              livePhysics={livePhysics}
              isPhysicsRunning={isPhysicsRunning}
              onTogglePhysics={handleTogglePhysics}
              onReheat={reheat}
            />
          </div>
          <div className="pointer-events-auto w-full max-w-[740px]">
            <TemporalSlider
              minTimestamp={timeBounds.min}
              maxTimestamp={timeBounds.max}
              value={asOfTimestamp}
              onChange={handleTimelineScrub}
              layer={layerMode}
              onLayerChange={setLayerMode}
              disabled={actions.length === 0}
              isPlaying={isTimelinePlaying}
              onTogglePlay={handleToggleTimelinePlay}
              onJumpLatest={handleJumpTimelineLatest}
              baselineTimestamp={baselineTimestamp}
              onToggleBaseline={handleToggleBaseline}
              ticks={scrubberTicks}
            />
          </div>
        </div>
        <LiveTraceOverlay
          actions={actions}
          selectedAction={selectedAction}
          onSelectNode={handleSelectTraceNode}
          onHighlightChange={setTraceHighlight}
          liveEvent={liveEvent}
          offsetForMinimap={showMinimap && nodes.length > 0}
        />
      </div>
    </div>
  );
};
