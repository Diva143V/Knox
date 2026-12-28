import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  FLOW_DOT_CYCLE_SEC,
  MAX_ANIMATED_EDGES,
  bucketTimelineTicks,
  computeCrossHighlightSet,
  computeFlowDotPhase,
  computeTimelineDiffStates,
  resolveTimelineDiffState,
  selectFlowAnimatedEdgeIds,
} from "../components/graph/KnoxGraphCanvas/graphAtlasEffects.ts";
import { withNodeDimensions } from "../components/graph/KnoxGraphCanvas/graphNodeDimensions.ts";

describe("graphAtlasEffects", () => {
  it("computes 1-hop cross-highlight nodes and edges", () => {
    const edges = [
      { id: "e1", source: "act_1", target: "codefile:src/db.rs" },
      { id: "e2", source: "act_2", target: "codefile:src/db.rs" },
      { id: "e3", source: "act_3", target: "codefile:src/auth.rs" },
    ];
    const { hotNodeIds, hotEdgeIds } = computeCrossHighlightSet(
      "codefile:src/db.rs",
      edges
    );
    assert.deepEqual(
      [...hotNodeIds].sort(),
      ["act_1", "act_2", "codefile:src/db.rs"]
    );
    assert.deepEqual([...hotEdgeIds].sort(), ["e1", "e2"]);
  });

  it("returns empty sets when no node is focused", () => {
    const { hotNodeIds, hotEdgeIds } = computeCrossHighlightSet(null, [
      { id: "e1", source: "a", target: "b" },
    ]);
    assert.equal(hotNodeIds.size, 0);
    assert.equal(hotEdgeIds.size, 0);
  });

  it("computes deterministic flow dot phase within cycle bounds", () => {
    const p1 = computeFlowDotPhase(120, 340);
    const p2 = computeFlowDotPhase(120, 340);
    const p3 = computeFlowDotPhase(500, 120);
    assert.equal(p1, p2);
    assert.notEqual(p1, p3);
    assert.ok(p1 >= 0 && p1 < FLOW_DOT_CYCLE_SEC);
    assert.equal(computeFlowDotPhase(Number.NaN, 100), 0);
  });

  it("caps animated edge IDs with primary trace priority", () => {
    const primary = Array.from({ length: 3 }, (_, i) => `trace-${i}`);
    const secondary = Array.from({ length: 50 }, (_, i) => `hover-${i}`);
    const selected = selectFlowAnimatedEdgeIds(primary, secondary);
    assert.equal(selected.size, MAX_ANIMATED_EDGES);
    assert.ok(selected.has("trace-0"));
    assert.ok(selected.has("trace-2"));
    assert.ok(selected.has("hover-0"));
    assert.ok(!selected.has("hover-49"));
  });

  it("computes baseline vs new temporal diff states and resolves project-prefixed IDs and symbols", () => {
    const actions = [
      {
        id: "a1",
        timestamp: "2026-01-01T09:00:00Z",
        files: ["src\\db.rs"],
        symbols: ["src/db.rs::open_pool"],
      },
      {
        id: "a2",
        timestamp: "2026-01-01T10:00:00Z",
        files: ["src/db.rs", "src/cache/retry.rs"],
        symbols: ["src/db.rs::open_pool", "retry_once"],
      },
      {
        id: "a3",
        timestamp: "2026-01-01T11:00:00Z",
        files: ["src/future.rs"],
        symbols: ["future_fn"],
      },
    ];
    const baseline = Date.parse("2026-01-01T09:30:00Z");
    const asOf = Date.parse("2026-01-01T10:30:00Z");
    const diff = computeTimelineDiffStates(actions, baseline, asOf);

    assert.equal(diff.get("a1"), "baseline");
    assert.equal(diff.get("a2"), "new");
    assert.equal(diff.get("a3"), undefined);
    // Shared file/symbol keeps baseline state under project-prefix-free keys
    assert.equal(diff.get("file:src/db.rs"), "baseline");
    assert.equal(diff.get("file:src/cache/retry.rs"), "new");
    assert.equal(diff.get("file:src/future.rs"), undefined);
    assert.equal(diff.get("sym:src/db.rs::open_pool"), "baseline");
    assert.equal(diff.get("sym:retry_once"), "new");
    assert.equal(diff.get("sym:future_fn"), undefined);

    // Resolution against real project-prefixed React Flow node IDs
    assert.equal(resolveTimelineDiffState(diff, "a1"), "baseline");
    assert.equal(resolveTimelineDiffState(diff, "a2"), "new");
    assert.equal(resolveTimelineDiffState(diff, "codefile:Knox:src/db.rs"), "baseline");
    assert.equal(resolveTimelineDiffState(diff, "codefile:Knox:src/cache/retry.rs"), "new");
    assert.equal(resolveTimelineDiffState(diff, "file:Knox:src\\db.rs"), "baseline");
    assert.equal(resolveTimelineDiffState(diff, "codesym:Knox:src/db.rs::open_pool"), "baseline");
    assert.equal(resolveTimelineDiffState(diff, "codesym:Knox:src/cache/retry.rs::retry_once"), "new");
    assert.equal(resolveTimelineDiffState(diff, "codefile:Knox:src/future.rs"), null);
    assert.equal(
      resolveTimelineDiffState(diff, "orb-file-1", { kind: "file", filePath: "src\\cache\\retry.rs" }),
      "new"
    );
    // Symbol node without matching symbol diff must not inherit parent file diff
    assert.equal(
      resolveTimelineDiffState(diff, "codesym:Knox:src/db.rs::unrelated_fn", {
        kind: "symbol",
        filePath: "src/db.rs",
      }),
      null
    );
  });

  it("handles degenerate and duplicate timeline ticks safely", () => {
    assert.deepEqual(bucketTimelineTicks([1000, 1000], 1000, 1000, 10), []);
    assert.deepEqual(bucketTimelineTicks([], 0, 1000, 10), []);
    const dupes = [100, 200, 200, 500, 500, 900];
    const ticks = bucketTimelineTicks(dupes, 100, 900, 20);
    assert.deepEqual(ticks, [0, 0.125, 0.5, 1]);
  });

  it("buckets dense timeline timestamps to at most maxTicks", () => {
    const minTs = 1000;
    const maxTs = 101000;
    const dense = Array.from({ length: 120 }, (_, i) => minTs + i * 800);
    const ticks = bucketTimelineTicks(dense, minTs, maxTs, 20);
    assert.ok(ticks.length > 0 && ticks.length <= 20);
    assert.ok(ticks.every((t) => t >= 0 && t <= 1));
  });

  it("seeds measured dimensions for codeNode and subsystemClusterNode", () => {
    const nodes = withNodeDimensions([
      { id: "c1", type: "codeNode", position: { x: 0, y: 0 }, data: {} },
      { id: "s1", type: "subsystemClusterNode", position: { x: 0, y: 0 }, data: {} },
    ]);
    assert.equal(nodes[0].measured?.width, 220);
    assert.equal(nodes[0].measured?.height, 84);
    assert.equal(nodes[1].measured?.width, 200);
    assert.equal(nodes[1].measured?.height, 52);
  });
});
