import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  computeHopDistances,
  computeIsometricPlaneOffset,
  computeRadialWheelPositions,
} from "../components/graph/KnoxGraphCanvas/graphAtlasPhase2.ts";

describe("graphAtlasPhase2", () => {
  it("handles empty and single-node radial layouts safely", () => {
    assert.equal(computeRadialWheelPositions([], []).size, 0);
    const single = computeRadialWheelPositions([{ id: "solo", type: "actionNode" }], [], 100, 200);
    assert.deepEqual(single.get("solo"), { x: 100, y: 200 });
  });

  it("places hubs inside code nodes and decision nodes on the outer ring", () => {
    const nodes = [
      { id: "project:root", type: "projectRootNode" },
      { id: "codefile:src/db.rs", type: "codeNode", data: { subsystem: "storage" } },
      { id: "codefile:src/api.rs", type: "codeNode", data: { subsystem: "api" } },
      { id: "act_1", type: "actionNode" },
      { id: "act_2", type: "actionNode" },
    ];
    const edges = [
      { source: "act_1", target: "codefile:src/db.rs" },
      { source: "act_2", target: "codefile:src/api.rs" },
    ];
    const cx = 600;
    const cy = 400;
    const pos = computeRadialWheelPositions(nodes, edges, cx, cy);
    assert.equal(pos.size, 5);

    const dist = (id: string) => {
      const p = pos.get(id)!;
      assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y));
      return Math.hypot(p.x - cx, p.y - cy);
    };

    assert.ok(dist("project:root") < dist("codefile:src/db.rs"));
    assert.ok(dist("codefile:src/db.rs") < dist("act_1"));
  });

  it("computes BFS hop distances up to maxHops", () => {
    const edges = [
      { source: "a", target: "b" },
      { source: "b", target: "c" },
      { source: "c", target: "d" },
      { source: "d", target: "e" },
    ];
    const hops = computeHopDistances("a", edges, 2);
    assert.equal(hops.get("a"), 0);
    assert.equal(hops.get("b"), 1);
    assert.equal(hops.get("c"), 2);
    assert.equal(hops.get("d"), undefined);
    assert.equal(hops.get("e"), undefined);
    assert.equal(computeHopDistances(null, edges, 3).size, 0);
  });

  it("handles radial wheel layouts with missing layers and file circleNodes", () => {
    const cx = 500;
    const cy = 500;
    const nodes = [
      { id: "orb-file", type: "circleNode", data: { kind: "file" } },
      { id: "orb-action", type: "circleNode", data: { kind: "action" } },
    ];
    const pos = computeRadialWheelPositions(nodes, [{ source: "orb-action", target: "orb-file" }], cx, cy);
    assert.equal(pos.size, 2);
    const dist = (id: string) => {
      const p = pos.get(id)!;
      return Math.hypot(p.x - cx, p.y - cy);
    };
    assert.ok(dist("orb-file") < dist("orb-action"));
  });

  it("returns plane vertical separation offsets only in exploded mode", () => {
    assert.equal(computeIsometricPlaneOffset("codeNode", undefined, "flat"), 0);
    assert.equal(computeIsometricPlaneOffset("codeNode", undefined, "isometric"), 0);
    assert.equal(computeIsometricPlaneOffset("codeNode", undefined, "exploded"), 180);
    assert.equal(computeIsometricPlaneOffset("actionNode", undefined, "exploded"), -180);
    assert.equal(computeIsometricPlaneOffset("circleNode", { kind: "file" }, "exploded"), 180);
    assert.equal(computeIsometricPlaneOffset("circleNode", { kind: "action" }, "exploded"), -180);
    assert.equal(computeIsometricPlaneOffset("subsystemClusterNode", undefined, "exploded"), 180);
  });
});
