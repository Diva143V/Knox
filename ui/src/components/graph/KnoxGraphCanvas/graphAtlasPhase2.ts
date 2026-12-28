export interface LayoutableNode {
  id: string;
  type?: string;
  data?: Record<string, unknown>;
}

export interface LayoutableEdge {
  source: string;
  target: string;
}

export type PlaneMode = "flat" | "isometric" | "exploded";

const TWO_PI = Math.PI * 2;

function isCodeLayerNode(node: LayoutableNode): boolean {
  if (
    node.type === "codeNode" ||
    node.type === "fileNode" ||
    node.type === "subsystemClusterNode"
  ) {
    return true;
  }
  if (node.type === "circleNode") {
    return node.data?.kind === "file";
  }
  return false;
}

function isHubNode(node: LayoutableNode): boolean {
  return node.type === "projectRootNode" || node.type === "subsystemClusterNode";
}

/**
 * Graph Atlas **Radial Wheel** layout (prototypes 04, 14, 18):
 * - Hubs (`projectRootNode`, `subsystemClusterNode`) sit on the inner ring.
 * - Code nodes (`codeNode`, `fileNode`, file orbs) fan out on the middle ring
 *   grouped by their connected hub/subsystem.
 * - Decision / action nodes sit on the outer ring, ordered toward the mean
 *   angle of their neighbors so cross-layer bridges radiate cleanly.
 */
export function computeRadialWheelPositions(
  nodes: LayoutableNode[],
  edges: LayoutableEdge[],
  centerX: number = 600,
  centerY: number = 420
): Map<string, { x: number; y: number }> {
  const positions = new Map<string, { x: number; y: number }>();
  if (nodes.length === 0) return positions;
  if (nodes.length === 1) {
    positions.set(nodes[0].id, { x: centerX, y: centerY });
    return positions;
  }

  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const adj = new Map<string, string[]>();
  for (const n of nodes) adj.set(n.id, []);
  for (const e of edges) {
    if (nodeById.has(e.source) && nodeById.has(e.target)) {
      adj.get(e.source)!.push(e.target);
      adj.get(e.target)!.push(e.source);
    }
  }

  const hubs = nodes.filter(isHubNode);
  const codeNodes = nodes.filter((n) => !isHubNode(n) && isCodeLayerNode(n));
  const decisionNodes = nodes.filter((n) => !isHubNode(n) && !isCodeLayerNode(n));

  // Scale rings smoothly with graph density so nodes stay legible.
  const hubRadius = hubs.length <= 1 ? 0 : Math.max(150, hubs.length * 42);
  const codeRadius = Math.max(
    hubRadius + 190,
    codeNodes.length * 28,
    290
  );
  const decisionRadius = Math.max(
    codeRadius + 240,
    decisionNodes.length * 36,
    520
  );

  const angleMap = new Map<string, number>();

  // 1. Place hubs on inner ring
  hubs.forEach((hub, idx) => {
    const angle = -Math.PI / 2 + (TWO_PI * idx) / Math.max(1, hubs.length);
    angleMap.set(hub.id, angle);
    positions.set(hub.id, {
      x: Math.round(centerX + Math.cos(angle) * hubRadius),
      y: Math.round(centerY + Math.sin(angle) * hubRadius),
    });
  });

  // 2. Sort code nodes by subsystem/hub angle so clusters stay contiguous
  const sortedCode = [...codeNodes].sort((a, b) => {
    const subA = String(a.data?.subsystem ?? "");
    const subB = String(b.data?.subsystem ?? "");
    if (subA !== subB) return subA.localeCompare(subB);
    return a.id.localeCompare(b.id);
  });
  sortedCode.forEach((node, idx) => {
    const angle = -Math.PI / 2 + (TWO_PI * idx) / Math.max(1, sortedCode.length);
    angleMap.set(node.id, angle);
    positions.set(node.id, {
      x: Math.round(centerX + Math.cos(angle) * codeRadius),
      y: Math.round(centerY + Math.sin(angle) * codeRadius),
    });
  });

  // 3. Order decision nodes by mean angle of already-placed neighbors
  const meanNeighborAngle = (id: string, fallbackIdx: number): number => {
    const neighbors = adj.get(id) ?? [];
    let sx = 0;
    let sy = 0;
    let count = 0;
    for (const nb of neighbors) {
      const a = angleMap.get(nb);
      if (a !== undefined) {
        sx += Math.cos(a);
        sy += Math.sin(a);
        count++;
      }
    }
    if (count > 0) return Math.atan2(sy, sx);
    return -Math.PI / 2 + (TWO_PI * fallbackIdx) / Math.max(1, decisionNodes.length);
  };

  const sortedDecisions = decisionNodes
    .map((node, idx) => ({ node, targetAngle: meanNeighborAngle(node.id, idx) }))
    .sort((a, b) => a.targetAngle - b.targetAngle);

  sortedDecisions.forEach(({ node }, idx) => {
    const angle =
      -Math.PI / 2 + (TWO_PI * idx) / Math.max(1, sortedDecisions.length);
    angleMap.set(node.id, angle);
    positions.set(node.id, {
      x: Math.round(centerX + Math.cos(angle) * decisionRadius),
      y: Math.round(centerY + Math.sin(angle) * decisionRadius),
    });
  });

  return positions;
}

/**
 * Graph Atlas **Impact Radius** BFS (prototype 13):
 * Returns a map of `nodeId -> hopDistance` for all nodes reachable within
 * `maxHops` undirected edges from `focusNodeId`.
 */
export function computeHopDistances(
  focusNodeId: string | null,
  edges: LayoutableEdge[],
  maxHops: number = 3
): Map<string, number> {
  const distances = new Map<string, number>();
  if (!focusNodeId || maxHops < 0) return distances;

  const adj = new Map<string, string[]>();
  for (const e of edges) {
    if (!adj.has(e.source)) adj.set(e.source, []);
    if (!adj.has(e.target)) adj.set(e.target, []);
    adj.get(e.source)!.push(e.target);
    adj.get(e.target)!.push(e.source);
  }

  distances.set(focusNodeId, 0);
  const queue: string[] = [focusNodeId];

  for (let i = 0; i < queue.length; i++) {
    const current = queue[i];
    const depth = distances.get(current)!;
    if (depth >= maxHops) continue;
    for (const neighbor of adj.get(current) ?? []) {
      if (!distances.has(neighbor)) {
        distances.set(neighbor, depth + 1);
        queue.push(neighbor);
      }
    }
  }

  return distances;
}

/**
 * Returns the vertical Y offset (in world pixels) used when separating the
 * Code Layer and Decision Layer in **Isometric Stacked Planes** mode
 * (prototype 17).
 */
export function computeIsometricPlaneOffset(
  nodeType: string | undefined,
  data: Record<string, unknown> | undefined,
  planeMode: PlaneMode
): number {
  if (planeMode !== "exploded") return 0;
  const isCode = isCodeLayerNode({ id: "", type: nodeType, data });
  return isCode ? 180 : -180;
}
