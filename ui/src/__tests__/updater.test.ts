import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  checkForAppUpdate,
  computeDownloadPercent,
  formatUpdateStatus,
  isTauriUpdaterSupported,
  normalizeUpdateError,
} from "../lib/updater.ts";

describe("Desktop updater helpers", () => {
  it("reports unsupported when running outside the Tauri webview", async () => {
    assert.equal(isTauriUpdaterSupported(), false);
    const result = await checkForAppUpdate();
    assert.deepEqual(result, { status: "unsupported" });
  });

  it("formats each updater status clearly", () => {
    assert.equal(
      formatUpdateStatus({ status: "idle" }),
      "Signed Windows updates via GitHub Releases."
    );
    assert.equal(
      formatUpdateStatus({ status: "up-to-date" }),
      "You are running the latest version."
    );
    assert.equal(
      formatUpdateStatus({ status: "available", version: "2.2.0" }),
      "Version 2.2.0 is available."
    );
    assert.equal(
      formatUpdateStatus({ status: "downloading", progress: 42.6 }),
      "Downloading update… 43%"
    );
    assert.equal(
      formatUpdateStatus({ status: "downloading", progress: null }),
      "Downloading update…"
    );
    assert.equal(
      formatUpdateStatus({ status: "error", error: "network down" }),
      "Update check failed: network down"
    );
  });

  it("clamps download progress percentages and handles missing totals", () => {
    assert.equal(computeDownloadPercent(50, 0), null);
    assert.equal(computeDownloadPercent(50, undefined), null);
    assert.equal(computeDownloadPercent(25, 100), 25);
    assert.equal(computeDownloadPercent(150, 100), 100);
  });

  it("normalizes unknown error values", () => {
    assert.equal(normalizeUpdateError(new Error("bad signature")), "bad signature");
    assert.equal(normalizeUpdateError("timeout"), "timeout");
    assert.equal(normalizeUpdateError(""), "Unknown error");
  });
});
