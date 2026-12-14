import type { Edge, Node } from '@xyflow/react';
import type {
  DecisionKind,
  DecisionRelation,
  KnoxDecision,
} from '../../../src/domain/types';

export type GraphDisplayMode = 'cards' | 'cosmos';

export interface GraphFilterOptions {
  kind?: DecisionKind | 'all';
  currentOnly?: boolean;
  openDoubtsOnly?: boolean;
  search?: string;
}

export interface DecisionNodeData extends Record<string, unknown> {
  decision: KnoxDecision;
  mode: GraphDisplayMode;
  dimmed: boolean;
}

/**
 * Pure DAG layout and view-model mapper converting Knox decisions & relations
 * into positioned React Flow nodes and edges.
 */
export function buildDecisionGraphLayout(
  decisions: KnoxDecision[],
  relations: DecisionRelation[],
  filter: GraphFilterOptions = {},
  mode: GraphDisplayMode = 'cards',
): { nodes: Node<DecisionNodeData>[]; edges: Edge[] } {
  const searchLower = filter.search?.trim().toLowerCase() ?? '';

  const visible = decisions.filter((d) => {
    if (filter.currentOnly && !d.isCurrent) return false;
    if (filter.openDoubtsOnly && (d.kind !== 'doubt' || d.isResolved)) return false;
    if (filter.kind && filter.kind !== 'all' && d.kind !== filter.kind) return false;
    return true;
  });

  const visibleIds = new Set(visible.map((d) => d.id));
  const depthMap = computeTopologicalDepths(visible, relations, visibleIds);

  const byDepth = new Map<number, KnoxDecision[]>();
  for (const d of visible) {
    const depth = depthMap.get(d.id) ?? 0;
    const bucket = byDepth.get(depth) ?? [];
    bucket.push(d);
    byDepth.set(depth, bucket);
  }

  const colWidth = mode === 'cards' ? 300 : 180;
  const rowHeight = mode === 'cards' ? 160 : 130;

  const nodes: Node<DecisionNodeData>[] = [];
  for (const [depth, group] of Array.from(byDepth.entries()).sort((a, b) => a[0] - b[0])) {
    const totalWidth = (group.length - 1) * colWidth;
    group.forEach((decision, index) => {
      const matchesSearch =
        !searchLower ||
        decision.summary.toLowerCase().includes(searchLower) ||
        decision.files.some((f) => f.toLowerCase().includes(searchLower)) ||
        decision.tags.some((t) => t.toLowerCase().includes(searchLower));

      nodes.push({
        id: decision.id,
        type: mode === 'cards' ? 'decisionNode' : 'cosmosNode',
        position: {
          x: index * colWidth - totalWidth / 2,
          y: depth * rowHeight,
        },
        data: {
          decision,
          mode,
          dimmed: Boolean(searchLower) && !matchesSearch,
        },
      });
    });
  }

  const edges: Edge[] = relations
    .filter((r) => visibleIds.has(r.sourceId) && visibleIds.has(r.targetId))
    .map((rel) => ({
      id: rel.id,
      source: rel.targetId,
      target: rel.sourceId,
      label: rel.relationType,
      animated: rel.relationType === 'contradicts',
      style: {
        strokeDasharray: rel.relationType === 'supersedes' ? '5 4' : undefined,
      },
    }));

  return { nodes, edges };
}

function computeTopologicalDepths(
  decisions: KnoxDecision[],
  relations: DecisionRelation[],
  visibleIds: Set<string>,
): Map<string, number> {
  const depths = new Map<string, number>();
  for (const d of decisions) depths.set(d.id, 0);

  for (let pass = 0; pass < Math.min(8, decisions.length); pass += 1) {
    let changed = false;
    for (const rel of relations) {
      if (!visibleIds.has(rel.sourceId) || !visibleIds.has(rel.targetId)) continue;
      const targetDepth = depths.get(rel.targetId) ?? 0;
      const sourceDepth = depths.get(rel.sourceId) ?? 0;
      if (sourceDepth <= targetDepth) {
        depths.set(rel.sourceId, targetDepth + 1);
        changed = true;
      }
    }
    if (!changed) break;
  }

  return depths;
}
