import type { Node, Edge } from "@xyflow/react";
import type { CodeLayerSnapshot, KnoxAction, Project } from "@/types/knox";
import type { GraphLayerMode } from "../TemporalSlider";
import { GRAPH_MARKERS } from "./graphMarkers";

export interface BuildCodeLayerArgs {
  proj: Project;
  projNodeId: string;
  projActions: KnoxAction[];
  projFileCounts: Map<string, number>;
  liveCodeLayer: CodeLayerSnapshot | null;
  expandedSubsystems: Record<string, boolean>;
  onToggleSubsystem: (name: string) => void;
  viewMode: string;
  layerMode: GraphLayerMode;
  fadedActionIds: Set<string>;
}

interface SubsystemClusterInput {
  proj: Project;
  projNodeId: string;
  subName: string;
  memberCount: number;
  expanded: boolean;
  onToggle: (name: string) => void;
}

interface CodeNodeInput {
  id: string;
  subNodeId: string;
  label: string;
  subtitle: string;
  filePath: string;
  kind: string;
  subName: string;
  provenance: "EXTRACTED" | "INFERRED";
  closedAt: string | null;
  faded: boolean;
  count?: number;
  viewMode: string;
}

function subsystemForFile(fp: string, explicit: string | null): string {
  if (explicit && explicit.trim().length > 0) return explicit;
  const parts = fp.replace(/\\/g, "/").split("/").filter(Boolean);
  return parts.length > 1 ? parts.slice(0, 2).join("/") : "root";
}

function pushSubsystemCluster(
  rawNodes: Node[],
  rawEdges: Edge[],
  input: SubsystemClusterInput
): void {
  const { proj, projNodeId, subName, memberCount, expanded, onToggle } = input;
  const subNodeId = `subsystem:${proj.name}:${subName}`;
  rawNodes.push({
    id: subNodeId,
    type: "subsystemClusterNode",
    position: { x: 0, y: 0 },
    data: { name: subName, memberCount, expanded, onToggle },
  });
  rawEdges.push({
    id: `sub-edge-${projNodeId}->${subNodeId}`,
    source: projNodeId,
    target: subNodeId,
    type: "causalEdge",
    data: { relation: "contains" },
    markerEnd: GRAPH_MARKERS.contains,
  });
}

function pushCodeNodeAndEdge(
  rawNodes: Node[],
  rawEdges: Edge[],
  input: CodeNodeInput
): void {
  const {
    id,
    subNodeId,
    label,
    subtitle,
    filePath,
    kind,
    subName,
    provenance,
    closedAt,
    faded,
    count = 1,
    viewMode,
  } = input;

  rawNodes.push({
    id,
    type: viewMode === "cosmos" ? "circleNode" : "codeNode",
    position: { x: 0, y: 0 },
    style: faded ? { opacity: 0.35 } : undefined,
    data:
      viewMode === "cosmos"
        ? {
            kind: "file",
            title: label,
            subtitle,
            filePath,
            count,
          }
        : {
            label,
            filePath,
            kind,
            subsystem: subName,
            provenance,
            closedAt,
          },
  });

  rawEdges.push({
    id: `contains-${subNodeId}->${id}`,
    source: subNodeId,
    target: id,
    type: "causalEdge",
    style: faded ? { opacity: 0.35, strokeDasharray: "4 3" } : undefined,
    className: faded
      ? "opacity-35 [&_.react-flow__edge-path]:[stroke-dasharray:4_3]!"
      : undefined,
    data: { relation: "contains" },
    markerEnd: GRAPH_MARKERS.contains,
  });
}

function appendLiveCodeLayer(
  rawNodes: Node[],
  rawEdges: Edge[],
  liveCodeLayer: CodeLayerSnapshot,
  args: BuildCodeLayerArgs
): void {
  const { proj, projNodeId, projActions, expandedSubsystems, onToggleSubsystem, viewMode, layerMode, fadedActionIds } = args;
  const subCounts = new Map<string, number>();
  const liveFileMap = new Map<string, string>();
  const liveSymMap = new Map<string, string>();

  liveCodeLayer.files.forEach((f) => {
    const sub = subsystemForFile(f.path, f.subsystem);
    subCounts.set(sub, (subCounts.get(sub) ?? 0) + 1);
  });
  liveCodeLayer.symbols.forEach((s) => {
    const sub = subsystemForFile(s.file_path, s.subsystem);
    subCounts.set(sub, (subCounts.get(sub) ?? 0) + 1);
  });

  subCounts.forEach((memberCount, subName) => {
    pushSubsystemCluster(rawNodes, rawEdges, {
      proj,
      projNodeId,
      subName,
      memberCount,
      expanded: expandedSubsystems[subName] ?? false,
      onToggle: onToggleSubsystem,
    });
  });

  const bridgeProvByTarget = new Map<string, "EXTRACTED" | "INFERRED">();
  liveCodeLayer.bridge_edges.forEach((b) => {
    const existing = bridgeProvByTarget.get(b.target_key);
    if (!existing || b.provenance === "EXTRACTED") {
      bridgeProvByTarget.set(b.target_key, b.provenance);
    }
  });

  liveCodeLayer.files.forEach((f) => {
    const subName = subsystemForFile(f.path, f.subsystem);
    if (!(expandedSubsystems[subName] ?? false)) return;
    const id = `codefile:${proj.name}:${f.path}`;
    liveFileMap.set(f.path, id);
    const provenance = bridgeProvByTarget.get(f.path) ?? "EXTRACTED";
    pushCodeNodeAndEdge(rawNodes, rawEdges, {
      id,
      subNodeId: `subsystem:${proj.name}:${subName}`,
      label: f.path.split(/[/\\]/).pop() || f.path,
      subtitle: `${f.path} (${provenance})`,
      filePath: f.path,
      kind: "file",
      subName,
      provenance,
      closedAt: f.closed_at,
      faded: Boolean(f.closed_at),
      viewMode,
    });
  });

  liveCodeLayer.symbols.forEach((s) => {
    const subName = subsystemForFile(s.file_path, s.subsystem);
    if (!(expandedSubsystems[subName] ?? false)) return;
    const id = `codesym:${proj.name}:${s.key}`;
    liveSymMap.set(s.key, id);
    const provenance = bridgeProvByTarget.get(s.key) ?? "EXTRACTED";
    pushCodeNodeAndEdge(rawNodes, rawEdges, {
      id,
      subNodeId: `subsystem:${proj.name}:${subName}`,
      label: s.name,
      subtitle: `${s.key} (${provenance})`,
      filePath: s.file_path,
      kind: s.kind || "symbol",
      subName,
      provenance,
      closedAt: s.closed_at,
      faded: Boolean(s.closed_at),
      viewMode,
    });
  });

  liveCodeLayer.code_edges.forEach((ce, idx) => {
    const src = liveSymMap.get(ce.from_key) ?? liveFileMap.get(ce.from_key);
    const tgt = liveSymMap.get(ce.to_key) ?? liveFileMap.get(ce.to_key);
    if (!src || !tgt) return;
    rawEdges.push({
      id: `code-edge-${idx}-${src}->${tgt}`,
      source: src,
      target: tgt,
      type: "causalEdge",
      style: ce.provenance === "INFERRED" ? { strokeDasharray: "4 3" } : undefined,
      data: { relation: ce.edge_type.toLowerCase() },
      markerEnd: GRAPH_MARKERS.targets,
    });
  });

  if (layerMode === "unified") {
    const actionIds = new Set(projActions.map((a) => a.id));
    liveCodeLayer.bridge_edges.forEach((be, idx) => {
      if (!actionIds.has(be.action_id)) return;
      const tgt = liveSymMap.get(be.target_key) ?? liveFileMap.get(be.target_key);
      if (!tgt) return;
      const edgeFaded = fadedActionIds.has(be.action_id);
      rawEdges.push({
        id: `bridge-${idx}-${be.action_id}->${tgt}`,
        source: be.action_id,
        target: tgt,
        type: "causalEdge",
        style:
          edgeFaded || be.provenance === "INFERRED"
            ? { opacity: edgeFaded ? 0.35 : 1, strokeDasharray: "4 3" }
            : undefined,
        data: { relation: be.edge_type.toLowerCase() },
        markerEnd: GRAPH_MARKERS.targets,
      });
    });
  }
}

function appendFallbackFileLayer(
  rawNodes: Node[],
  rawEdges: Edge[],
  args: BuildCodeLayerArgs
): void {
  const { proj, projNodeId, projActions, projFileCounts, expandedSubsystems, onToggleSubsystem, viewMode, layerMode, fadedActionIds } = args;
  const sortedFiles = Array.from(projFileCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 15);
  const subsystemCounts = new Map<string, number>();
  sortedFiles.forEach(([filePath]) => {
    const sub = subsystemForFile(filePath, null);
    subsystemCounts.set(sub, (subsystemCounts.get(sub) ?? 0) + 1);
  });

  subsystemCounts.forEach((memberCount, subName) => {
    pushSubsystemCluster(rawNodes, rawEdges, {
      proj,
      projNodeId,
      subName,
      memberCount,
      expanded: expandedSubsystems[subName] ?? false,
      onToggle: onToggleSubsystem,
    });
  });

  sortedFiles.forEach(([filePath, count]) => {
    const subName = subsystemForFile(filePath, null);
    if (!(expandedSubsystems[subName] ?? false)) return;
    const fileNodeId = `file:${proj.name}:${filePath}`;
    const touchingActions = projActions.filter((a) => a.files && a.files.includes(filePath));
    const hasDirectAction = touchingActions.length > 0;
    const provenance = hasDirectAction ? "EXTRACTED" : "INFERRED";
    const fileFaded = hasDirectAction && touchingActions.every((a) => fadedActionIds.has(a.id));

    pushCodeNodeAndEdge(rawNodes, rawEdges, {
      id: fileNodeId,
      subNodeId: `subsystem:${proj.name}:${subName}`,
      label: filePath.split(/[/\\]/).pop() || filePath,
      subtitle: `${filePath} (${provenance})`,
      filePath,
      kind: "file",
      subName,
      provenance,
      closedAt: null,
      faded: fileFaded,
      count,
      viewMode,
    });

    if (layerMode === "unified") {
      touchingActions.forEach((action) => {
        const edgeFaded = fadedActionIds.has(action.id);
        rawEdges.push({
          id: `targets-${action.id}->${fileNodeId}`,
          source: action.id,
          target: fileNodeId,
          type: "causalEdge",
          style: edgeFaded ? { opacity: 0.35, strokeDasharray: "4 3" } : undefined,
          className: edgeFaded
            ? "opacity-35 [&_.react-flow__edge-path]:[stroke-dasharray:4_3]!"
            : undefined,
          data: { relation: "targets" },
          markerEnd: GRAPH_MARKERS.targets,
        });
      });
    }
  });
}

/**
 * Appends Code Layer subsystem clusters, files, symbols, code edges, and
 * unified bridge edges into `rawNodes` and `rawEdges`.
 */
export function appendCodeLayerElements(
  rawNodes: Node[],
  rawEdges: Edge[],
  args: BuildCodeLayerArgs
): void {
  const { liveCodeLayer } = args;
  const hasLiveCode =
    liveCodeLayer !== null &&
    (liveCodeLayer.files.length > 0 || liveCodeLayer.symbols.length > 0);

  if (hasLiveCode && liveCodeLayer) {
    appendLiveCodeLayer(rawNodes, rawEdges, liveCodeLayer, args);
    return;
  }
  appendFallbackFileLayer(rawNodes, rawEdges, args);
}
