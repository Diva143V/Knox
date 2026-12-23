import type { Edge, Node, Viewport } from "@xyflow/react";

/**
 * Default number of Code Layer nodes requested from the Tauri backend.
 * Raised from 300 to 1200 now that KnoxGraphCanvas enables viewport culling;
 * stays well below the backend `RelateAdapter::export_code_layer_snapshot` clamp of 5000.
 */
export const DEFAULT_CODE_LAYER_MAX_NODES = 1200;

/** Extra world-space padding around the viewport so panning does not pop nodes in abruptly. */
export const VIEWPORT_CULL_MARGIN_PX = 240;

/** Graphs at or below this node count bypass culling so every node stays mounted. */
export const VIEWPORT_CULL_THRESHOLD = 150;

const FALLBACK_NODE_WIDTH = 240;
const FALLBACK_NODE_HEIGHT = 130;

export interface GraphViewportBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface ViewportCullOptions {
  threshold?: number;
  pinnedIds?: ReadonlySet<string>;
}

export interface CulledGraph<N extends Node, E extends Edge> {
  nodes: N[];
  edges: E[];
  culled: boolean;
}

/** Converts a React Flow screen-space viewport + container size into world-space bounds. */
export function viewportToWorldBounds(
  viewport: Viewport,
  width: number,
  height: number,
  marginPx: number = VIEWPORT_CULL_MARGIN_PX
): GraphViewportBounds {
  const safeZoom = Number.isFinite(viewport.zoom) && viewport.zoom > 0 ? viewport.zoom : 1;
  const safeWidth = Number.isFinite(width) && width > 0 ? width : 0;
  const safeHeight = Number.isFinite(height) && height > 0 ? height : 0;
  const worldMargin = marginPx / safeZoom;

  const minX = -viewport.x / safeZoom - worldMargin;
  const minY = -viewport.y / safeZoom - worldMargin;
  const maxX = (safeWidth - viewport.x) / safeZoom + worldMargin;
  const maxY = (safeHeight - viewport.y) / safeZoom + worldMargin;

  return { minX, minY, maxX, maxY };
}

/** Returns true if the node's bounding box intersects the given world-space viewport bounds. */
export function isNodeInViewport(node: Node, bounds: GraphViewportBounds): boolean {
  const x = node.position?.x ?? 0;
  const y = node.position?.y ?? 0;
  const width = node.measured?.width ?? node.width ?? FALLBACK_NODE_WIDTH;
  const height = node.measured?.height ?? node.height ?? FALLBACK_NODE_HEIGHT;

  return (
    x + width >= bounds.minX &&
    x <= bounds.maxX &&
    y + height >= bounds.minY &&
    y <= bounds.maxY
  );
}

/**
 * Culls large graphs to nodes intersecting `bounds` (plus any `pinnedIds` such as
 * the selected action or active trace replay path) and edges connecting visible nodes.
 */
export function cullGraphToViewport<N extends Node, E extends Edge>(
  nodes: N[],
  edges: E[],
  bounds: GraphViewportBounds | null,
  options: ViewportCullOptions = {}
): CulledGraph<N, E> {
  const threshold = options.threshold ?? VIEWPORT_CULL_THRESHOLD;
  if (!bounds || nodes.length <= threshold) {
    return { nodes, edges, culled: false };
  }

  const pinnedIds = options.pinnedIds;
  const visibleIds = new Set<string>();
  const visibleNodes: N[] = [];

  for (const node of nodes) {
    if (pinnedIds?.has(node.id) || isNodeInViewport(node, bounds)) {
      visibleIds.add(node.id);
      visibleNodes.push(node);
    }
  }

  const visibleEdges = edges.filter(
    (edge) => visibleIds.has(edge.source) && visibleIds.has(edge.target)
  );

  return {
    nodes: visibleNodes,
    edges: visibleEdges,
    culled: visibleNodes.length < nodes.length || visibleEdges.length < edges.length,
  };
}
