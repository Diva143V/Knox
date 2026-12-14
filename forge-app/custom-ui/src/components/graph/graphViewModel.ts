import type { Edge, Node } from '@xyflow/react';
import type {
  DecisionKind,
  DecisionRelation,
  KnoxDecision,
} from '../../../../src/domain/types';
import {
  buildDecisionGraphLayout,
  type GraphDisplayMode,
  type GraphFilterOptions,
} from '../../lib/graphLayout';

export interface RichGraphFilter extends GraphFilterOptions {
  actor?: string | 'all';
}

export interface SearchMatch {
  decision: KnoxDecision;
  score: number;
  matchField: 'summary' | 'symbol' | 'file' | 'tag' | 'actor' | 'kind' | 'rationale';
  matchDetail: string;
}

export interface BuildRichGraphParams {
  projectKey: string;
  decisions: KnoxDecision[];
  relations: DecisionRelation[];
  filter?: RichGraphFilter;
  mode?: GraphDisplayMode;
  showFileNodes?: boolean;
  selectedDecisionId?: string | null;
}

export interface RichGraphViewModel {
  nodes: Node[];
  edges: Edge[];
  stats: {
    actionCount: number;
    fileCount: number;
  };
}

export function scoreGraphSearchMatches(
  decisions: KnoxDecision[],
  query: string,
): SearchMatch[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];

  const matches: SearchMatch[] = [];
  for (const decision of decisions) {
    if (decision.summary.toLowerCase().includes(q)) {
      matches.push({ decision, score: 100, matchField: 'summary', matchDetail: decision.summary });
      continue;
    }
    const sym = decision.symbols?.find((s) => s.toLowerCase().includes(q));
    if (sym) {
      matches.push({ decision, score: 85, matchField: 'symbol', matchDetail: sym });
      continue;
    }
    const file = decision.files.find((f) => f.toLowerCase().includes(q));
    if (file) {
      matches.push({ decision, score: 75, matchField: 'file', matchDetail: file });
      continue;
    }
    const tag = decision.tags.find((t) => t.toLowerCase().includes(q));
    if (tag) {
      matches.push({ decision, score: 65, matchField: 'tag', matchDetail: tag });
      continue;
    }
    if (decision.actor.toLowerCase().includes(q)) {
      matches.push({ decision, score: 55, matchField: 'actor', matchDetail: decision.actor });
      continue;
    }
    if (decision.kind.toLowerCase().includes(q)) {
      matches.push({ decision, score: 50, matchField: 'kind', matchDetail: decision.kind });
      continue;
    }
    if (decision.rationale?.toLowerCase().includes(q)) {
      matches.push({ decision, score: 40, matchField: 'rationale', matchDetail: decision.rationale });
    }
  }

  return matches.sort((a, b) => b.score - a.score);
}

export function buildRichGraphViewModel({
  projectKey,
  decisions,
  relations,
  filter = {},
  mode = 'cards',
  showFileNodes = true,
  selectedDecisionId = null,
}: BuildRichGraphParams): RichGraphViewModel {
  const actorFiltered =
    filter.actor && filter.actor !== 'all'
      ? decisions.filter((d) => d.actor === filter.actor)
      : decisions;

  const baseLayout = buildDecisionGraphLayout(actorFiltered, relations, filter, mode);
  const searchLower = filter.search?.trim().toLowerCase() ?? '';
  const matchedIds = new Set(
    searchLower ? scoreGraphSearchMatches(actorFiltered, searchLower).map((m) => m.decision.id) : [],
  );

  const visibleDecisions = baseLayout.nodes.map((n) => n.data.decision);
  const fileCounts = new Map<string, number>();
  for (const d of visibleDecisions) {
    for (const f of d.files) {
      fileCounts.set(f, (fileCounts.get(f) ?? 0) + 1);
    }
  }

  const nodes: Node[] = [];
  const edges: Edge[] = [];

  if (visibleDecisions.length > 0) {
    const projectNodeId = `project:${projectKey || 'KNOX'}`;
    nodes.push({
      id: projectNodeId,
      type: mode === 'cards' ? 'projectRootNode' : 'circleNode',
      position: { x: mode === 'cards' ? -144 : -45, y: -170 },
      data:
        mode === 'cards'
          ? {
              name: projectKey || 'KNOX',
              projectKey: projectKey || 'KNOX',
              actionCount: visibleDecisions.length,
              fileCount: fileCounts.size,
              isSelected: false,
            }
          : {
              kind: 'project',
              title: projectKey || 'KNOX',
              subtitle: `${visibleDecisions.length} nodes`,
              isDimmed: Boolean(searchLower),
            },
    });

    const hasIncomingRelation = new Set(relations.map((r) => r.sourceId));
    for (const d of visibleDecisions) {
      if (!hasIncomingRelation.has(d.id)) {
        edges.push({
          id: `origin:${projectNodeId}->${d.id}`,
          source: projectNodeId,
          target: d.id,
          type: 'causalEdge',
          data: { relation: 'origin' },
        });
      }
    }
  }

  let maxY = 0;
  for (const layoutNode of baseLayout.nodes) {
    const d = layoutNode.data.decision;
    if (layoutNode.position.y > maxY) maxY = layoutNode.position.y;
    const isHighlighted = Boolean(searchLower) && matchedIds.has(d.id);
    const isDimmed = Boolean(searchLower) && !matchedIds.has(d.id);

    nodes.push({
      id: d.id,
      type: mode === 'cards' ? 'actionNode' : 'circleNode',
      position: layoutNode.position,
      selected: d.id === selectedDecisionId,
      data:
        mode === 'cards'
          ? {
              decision: d,
              isHighlighted,
              isDimmed,
              isSelected: d.id === selectedDecisionId,
            }
          : {
              kind: 'action',
              title: d.summary,
              subtitle: d.actor,
              decision: d,
              isHighlighted,
              isDimmed,
              isSelected: d.id === selectedDecisionId,
            },
    });
  }

  for (const relEdge of baseLayout.edges) {
    edges.push({
      ...relEdge,
      type: 'causalEdge',
      data: { relation: String(relEdge.label ?? 'relates_to') },
    });
  }

  let fileNodeCount = 0;
  if (showFileNodes && fileCounts.size > 0) {
    const fileEntries = Array.from(fileCounts.entries());
    const colWidth = mode === 'cards' ? 230 : 150;
    const totalWidth = (fileEntries.length - 1) * colWidth;
    const fileY = maxY + (mode === 'cards' ? 180 : 150);

    fileEntries.forEach(([filePath, count], idx) => {
      const fileNodeId = `file:${filePath}`;
      fileNodeCount += 1;
      const matchesFile = Boolean(searchLower) && filePath.toLowerCase().includes(searchLower);

      nodes.push({
        id: fileNodeId,
        type: mode === 'cards' ? 'fileNode' : 'circleNode',
        position: { x: idx * colWidth - totalWidth / 2, y: fileY },
        data:
          mode === 'cards'
            ? {
                filePath,
                count,
                isDimmed: Boolean(searchLower) && !matchesFile,
              }
            : {
                kind: 'file',
                title: filePath.split(/[/\\]/).pop() || filePath,
                subtitle: `${count} refs`,
                isDimmed: Boolean(searchLower) && !matchesFile,
              },
      });
    });

    for (const d of visibleDecisions) {
      for (const filePath of d.files) {
        edges.push({
          id: `targets:${d.id}->${filePath}`,
          source: d.id,
          target: `file:${filePath}`,
          type: 'causalEdge',
          data: { relation: 'targets' },
        });
      }
    }
  }

  return {
    nodes,
    edges,
    stats: {
      actionCount: visibleDecisions.length,
      fileCount: fileNodeCount,
    },
  };
}

export const DECISION_KIND_OPTIONS: Array<{ value: DecisionKind | 'all'; label: string }> = [
  { value: 'all', label: 'All Kinds' },
  { value: 'decide', label: 'Decide' },
  { value: 'doubt', label: 'Doubt' },
  { value: 'guardrail', label: 'Guardrail' },
  { value: 'note', label: 'Note' },
];
