import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Edge, Node } from "@xyflow/react";
import {
  DEFAULT_CODE_LAYER_MAX_NODES,
  VIEWPORT_CULL_THRESHOLD,
  cullGraphToViewport,
  isNodeInViewport,
  viewportToWorldBounds,
} from "../components/graph/KnoxGraphCanvas/graphViewport.ts";

function makeNode(id: string, x: number, y: number, width = 200, height = 100): Node {
  return {
    id,
    position: { x, y },
    width,
    height,
    data: {},
  };
}

describe("graphViewport culling helpers", () => {
  it("raises DEFAULT_CODE_LAYER_MAX_NODES above 300 and within backend clamp of 5000", () => {
    assert.ok(DEFAULT_CODE_LAYER_MAX_NODES > 300);
    assert.ok(DEFAULT_CODE_LAYER_MAX_NODES <= 5000);
  });

  it("converts screen viewport and size to padded world bounds", () => {
    const bounds = viewportToWorldBounds({ x: -100, y: 50, zoom: 2 }, 1000, 600, 100);
    // worldMargin = 100 / 2 = 50
    // minX = 100/2 - 50 = 0, maxX = 1100/2 + 50 = 600
    // minY = -50/2 - 50 = -75, maxY = 550/2 + 50 = 325
    assert.deepEqual(bounds, { minX: 0, minY: -75, maxX: 600, maxY: 325 });
  });

  it("checks node bounding box intersection with viewport bounds", () => {
    const bounds = { minX: 0, minY: 0, maxX: 500, maxY: 400 };
    assert.equal(isNodeInViewport(makeNode("inside", 100, 100), bounds), true);
    assert.equal(isNodeInViewport(makeNode("edge-overlap", -150, 50, 200, 100), bounds), true);
    assert.equal(isNodeInViewport(makeNode("outside-right", 600, 100), bounds), false);
    assert.equal(isNodeInViewport(makeNode("outside-top", 100, -200, 200, 100), bounds), false);
  });

  it("bypasses culling when node count is at or below threshold", () => {
    const nodes = [makeNode("a", 0, 0), makeNode("b", 9999, 9999)];
    const edges: Edge[] = [{ id: "e1", source: "a", target: "b" }];
    const result = cullGraphToViewport(nodes, edges, { minX: 0, minY: 0, maxX: 500, maxY: 500 });
    assert.equal(result.culled, false);
    assert.equal(result.nodes.length, 2);
    assert.equal(result.edges.length, 1);
  });

  it("culls off-screen nodes/edges above threshold while retaining pinned nodes", () => {
    const nodes = [
      makeNode("in-1", 50, 50),
      makeNode("in-2", 250, 100),
      makeNode("pinned-out", 5000, 5000),
      makeNode("culled-out", 6000, 6000),
    ];
    const edges: Edge[] = [
      { id: "e-in", source: "in-1", target: "in-2" },
      { id: "e-pinned", source: "in-1", target: "pinned-out" },
      { id: "e-culled", source: "in-1", target: "culled-out" },
    ];
    const result = cullGraphToViewport(
      nodes,
      edges,
      { minX: 0, minY: 0, maxX: 600, maxY: 400 },
      { threshold: 2, pinnedIds: new Set(["pinned-out"]) }
    );
    assert.equal(result.culled, true);
    assert.deepEqual(
      result.nodes.map((n) => n.id),
      ["in-1", "in-2", "pinned-out"]
    );
    assert.deepEqual(
      result.edges.map((e) => e.id),
      ["e-in", "e-pinned"]
    );
  });

  it("handles large graphs exceeding default VIEWPORT_CULL_THRESHOLD", () => {
    const nodes = Array.from({ length: VIEWPORT_CULL_THRESHOLD + 20 }, (_, i) =>
      makeNode(`n-${i}`, i < 10 ? 50 : 5000 + i * 10, 50)
    );
    const edges: Edge[] = [];
    const result = cullGraphToViewport(nodes, edges, { minX: 0, minY: 0, maxX: 500, maxY: 500 });
    assert.equal(result.culled, true);
    assert.equal(result.nodes.length, 10);
  });
});
