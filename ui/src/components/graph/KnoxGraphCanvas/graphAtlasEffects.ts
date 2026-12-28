export interface MinimalGraphEdge {
  id: string;
  source: string;
  target: string;
}

export interface MinimalTimedAction {
  id: string;
  timestamp: string;
  files?: string[];
  symbols?: string[];
}

export type TimelineDiffState = "baseline" | "new";

/** Cap simultaneous SVG `<animateMotion>` instances for smooth pan/zoom on large repos. */
export const MAX_ANIMATED_EDGES = 40;

/** Prototype timeline autoplay cadence (ms per step, matching `kg-dual-view-*.html`). */
export const TIMELINE_AUTOPLAY_MS = 1450;

/** Prototype flow-dot cycle duration in seconds (1 / (0.00022 * 1000) ≈ 4.54s). */
export const FLOW_DOT_CYCLE_SEC = 4.5;

/**
 * Given a hovered or pinned node ID and the current edges, returns the 1-hop
 * neighborhood of connected node IDs (including the focal node itself) and
 * incident edge IDs for Code ↔ Decision cross-highlighting.
 */
export function computeCrossHighlightSet(
  focusNodeId: string | null,
  edges: MinimalGraphEdge[]
): { hotNodeIds: Set<string>; hotEdgeIds: Set<string> } {
  const hotNodeIds = new Set<string>();
  const hotEdgeIds = new Set<string>();
  if (!focusNodeId) {
    return { hotNodeIds, hotEdgeIds };
  }
  hotNodeIds.add(focusNodeId);
  for (const edge of edges) {
    if (edge.source === focusNodeId || edge.target === focusNodeId) {
      hotEdgeIds.add(edge.id);
      hotNodeIds.add(edge.source);
      hotNodeIds.add(edge.target);
    }
  }
  return { hotNodeIds, hotEdgeIds };
}

/**
 * Deterministic stagger offset (in seconds, `[0, cycleSec)`) derived from edge
 * coordinates so adjacent traveling flow dots never march in lockstep.
 * Matches prototype formula `phase = Math.abs(b.y + a.x) * 0.004`.
 */
export function computeFlowDotPhase(
  sourceX: number,
  targetY: number,
  cycleSec: number = FLOW_DOT_CYCLE_SEC
): number {
  if (!Number.isFinite(sourceX) || !Number.isFinite(targetY) || cycleSec <= 0) {
    return 0;
  }
  const normalized = (Math.abs(targetY + sourceX) * 0.004) % 1;
  return Number((normalized * cycleSec).toFixed(3));
}

/**
 * Select at most `maxCount` edge IDs to mount traveling `<animateMotion>` dots,
 * prioritizing `primaryIds` (active trace replay edges) before `secondaryIds`
 * (hover/selected cross-highlight edges).
 */
export function selectFlowAnimatedEdgeIds(
  primaryIds: Iterable<string>,
  secondaryIds: Iterable<string>,
  maxCount: number = MAX_ANIMATED_EDGES
): Set<string> {
  const result = new Set<string>();
  if (maxCount <= 0) return result;

  for (const id of primaryIds) {
    if (result.size >= maxCount) return result;
    result.add(id);
  }
  for (const id of secondaryIds) {
    if (result.size >= maxCount) return result;
    result.add(id);
  }
  return result;
}

/**
 * Normalize a file path to forward slashes so diff keys match across platforms.
 */
function normalizeDiffPath(file: string): string {
  return file.replace(/\\/g, "/");
}

/**
 * Compute Graph Atlas temporal diff states (prototype 09) for actions and their
 * touched file/symbol node keys:
 * - Referenced at or before `baselineTs` → `"baseline"`
 * - Newly introduced in `(baselineTs, asOfTs]` → `"new"`
 *
 * File keys use `file:<normalized-path>` and symbol keys use `sym:<symbol>`
 * (project-prefix-free) so `resolveTimelineDiffState` can match project-scoped
 * React Flow node IDs (`codefile:<proj>:<path>`, `file:<proj>:<path>`,
 * `codesym:<proj>:<key>`).
 */
export function computeTimelineDiffStates(
  actions: MinimalTimedAction[],
  baselineTs: number | null,
  asOfTs: number
): Map<string, TimelineDiffState> {
  const diff = new Map<string, TimelineDiffState>();
  if (baselineTs === null || !Number.isFinite(baselineTs)) {
    return diff;
  }

  for (const action of actions) {
    const ts = Date.parse(action.timestamp);
    if (!Number.isFinite(ts) || ts > asOfTs) continue;
    const isBaseline = ts <= baselineTs;
    const state: TimelineDiffState = isBaseline ? "baseline" : "new";

    // Baseline always takes precedence for shared code anchors so previously
    // known nodes keep their baseline ring while truly new ones light up mint.
    if (!diff.has(action.id) || isBaseline) {
      diff.set(action.id, state);
    }

    for (const file of action.files ?? []) {
      const normalized = normalizeDiffPath(file);
      const key = `file:${normalized}`;
      if (!diff.has(key) || isBaseline) {
        diff.set(key, state);
      }
    }

    for (const sym of action.symbols ?? []) {
      const normalized = sym.trim();
      if (!normalized) continue;
      const key = `sym:${normalized}`;
      if (!diff.has(key) || isBaseline) {
        diff.set(key, state);
      }
    }
  }

  return diff;
}

/**
 * Resolve a React Flow node's temporal diff state from the map produced by
 * `computeTimelineDiffStates`, matching:
 * 1. Exact node ID (action nodes)
 * 2. Project-scoped symbol IDs (`codesym:<proj>:<key>`) via `sym:<key>` or short symbol name after `::`
 * 3. Project-scoped file IDs (`codefile:<proj>:<path>`, `file:<proj>:<path>`) or `data.filePath` on file nodes
 */
export function resolveTimelineDiffState(
  diffMap: Map<string, TimelineDiffState>,
  nodeId: string,
  nodeData?: Record<string, unknown>
): TimelineDiffState | null {
  if (diffMap.size === 0) return null;

  const direct = diffMap.get(nodeId);
  if (direct) return direct;

  if (nodeId.startsWith("codesym:")) {
    const firstColon = nodeId.indexOf(":");
    const secondColon = nodeId.indexOf(":", firstColon + 1);
    const symKey = secondColon >= 0 ? nodeId.slice(secondColon + 1) : nodeId.slice(firstColon + 1);
    const byKey = diffMap.get(`sym:${symKey}`);
    if (byKey) return byKey;
    if (symKey.includes("::")) {
      const shortName = symKey.split("::").pop();
      if (shortName) {
        const byShort = diffMap.get(`sym:${shortName}`);
        if (byShort) return byShort;
      }
    }
    return null;
  }

  if (nodeId.startsWith("codefile:") || nodeId.startsWith("file:")) {
    const firstColon = nodeId.indexOf(":");
    const secondColon = nodeId.indexOf(":", firstColon + 1);
    const rawPath = secondColon >= 0 ? nodeId.slice(secondColon + 1) : nodeId.slice(firstColon + 1);
    return diffMap.get(`file:${normalizeDiffPath(rawPath)}`) ?? null;
  }

  const filePath = nodeData?.filePath;
  if (typeof filePath === "string" && filePath.length > 0 && nodeData?.kind !== "symbol") {
    return diffMap.get(`file:${normalizeDiffPath(filePath)}`) ?? null;
  }

  return null;
}

/**
 * Convert an array of event timestamps into evenly bucketed scrubber tick
 * positions in `[0, 1]`, capped at `maxTicks` so dense histories stay legible.
 */
export function bucketTimelineTicks(
  timestamps: number[],
  minTs: number,
  maxTs: number,
  maxTicks: number = 24
): number[] {
  const span = maxTs - minTs;
  if (timestamps.length === 0 || span <= 0 || maxTicks <= 0) {
    return [];
  }

  const valid = timestamps
    .filter((t) => Number.isFinite(t) && t >= minTs && t <= maxTs)
    .sort((a, b) => a - b);
  if (valid.length === 0) return [];

  if (valid.length <= maxTicks) {
    return Array.from(
      new Set(valid.map((t) => Number(((t - minTs) / span).toFixed(4))))
    );
  }

  const seenBuckets = new Set<number>();
  const ticks: number[] = [];
  for (const t of valid) {
    const ratio = (t - minTs) / span;
    const bucket = Math.min(maxTicks - 1, Math.floor(ratio * maxTicks));
    if (!seenBuckets.has(bucket)) {
      seenBuckets.add(bucket);
      ticks.push(Number(ratio.toFixed(4)));
    }
  }
  return ticks;
}
