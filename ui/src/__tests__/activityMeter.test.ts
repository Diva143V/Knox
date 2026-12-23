import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { computeActivityMeterState } from "../components/layout/activityMeterState.ts";

describe("Activity Meter Token Economics Logic", () => {
  it("reports positive net ~est savings when avoided tokens exceed overhead", () => {
    const state = computeActivityMeterState(true, 450, 2450);
    assert.equal(state.netEst, 2000);
    assert.equal(state.isNegative, false);
    assert.equal(state.statusLabel, "MCP Live");
    assert.match(state.netLabel, /^\+2,000 tok ~est$/);
  });

  it("reports negative net ~est warning state when overhead exceeds avoided tokens", () => {
    const state = computeActivityMeterState(false, 900, 300);
    assert.equal(state.netEst, -600);
    assert.equal(state.isNegative, true);
    assert.equal(state.statusLabel, "MCP Idle");
    assert.match(state.netLabel, /^-600 tok ~est$/);
  });

  it("treats break-even token count as non-negative", () => {
    const state = computeActivityMeterState(true, 500, 500);
    assert.equal(state.netEst, 0);
    assert.equal(state.isNegative, false);
    assert.equal(state.netLabel, "+0 tok ~est");
  });
});
