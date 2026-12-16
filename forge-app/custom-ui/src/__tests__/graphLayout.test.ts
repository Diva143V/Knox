import { describe, expect, it } from 'vitest';
import { buildDecisionGraphLayout } from '../lib/graphLayout';
import { DemoBridgeAdapter } from '../services/demoBridge';

describe('Custom UI graphLayout & DemoBridgeAdapter (T-A10)', () => {
  it('lays out decisions into topological layers in cards and cosmos modes', async () => {
    const bridge = new DemoBridgeAdapter();
    const { decisions, relations } = await bridge.loadProjectGraph();

    const cards = buildDecisionGraphLayout(decisions, relations, {}, 'cards');
    expect(cards.nodes).toHaveLength(decisions.length);
    expect(cards.nodes.length).toBe(32);
    expect(cards.edges).toHaveLength(relations.length);
    expect(cards.edges.length).toBeGreaterThanOrEqual(40);

    const byId = new Map(cards.nodes.map((n) => [n.id, n]));
    expect(byId.get('demo-2')!.position.y).toBeGreaterThan(
      byId.get('demo-1')!.position.y,
    );
    expect(byId.get('demo-31')!.position.y).toBeGreaterThan(
      byId.get('demo-25')!.position.y,
    );

    const demo2 = decisions.find((d) => d.id === 'demo-2')!;
    const cosmos = buildDecisionGraphLayout(
      decisions,
      relations,
      { search: demo2.summary.slice(0, 18) },
      'cosmos',
    );
    const cosmosById = new Map(cosmos.nodes.map((n) => [n.id, n]));
    expect(cosmosById.get('demo-2')!.data.dimmed).toBe(false);
    expect(cosmosById.get('demo-1')!.data.dimmed).toBe(true);
  });
});
