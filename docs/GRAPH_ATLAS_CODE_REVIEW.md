# Graph Atlas Phase 1 & Phase 2 — Adversarial Code Review (`d:\Knox\ui`)

> **Review type:** Primary-source, fresh-context static audit  
> **Scope:** All Graph Atlas Phase 1 & Phase 2 additions and modifications across `ui/src/components/graph/**`, `ui/src/hooks/**`, `ui/src/globals.css`, and `ui/src/__tests__/graphAtlas*.test.ts`.

---

## Critical

### 1. `computeTimelineDiffStates` emits wrong node ID keys — temporal diff rings never render on code or file nodes
- **Files:**
  - `ui/src/components/graph/KnoxGraphCanvas/graphAtlasEffects.ts:118-126`
  - `ui/src/components/graph/KnoxGraphCanvas/buildCodeLayerNodes.ts:173,192,273`
  - `ui/src/components/graph/KnoxGraphCanvas/KnoxGraphCanvas.tsx:1084`
- **Failure scenario:** `computeTimelineDiffStates` writes keys `codefile:${normalized}` and `file:${file}` (omitting `${proj.name}:`). However, `buildCodeLayerNodes.ts` creates node IDs with a `${proj.name}:` prefix:
  - Live code file: `` `codefile:${proj.name}:${f.path}` `` (line 173)
  - Live code symbol: `` `codesym:${proj.name}:${s.key}` `` (line 192)
  - Fallback file node: `` `file:${proj.name}:${filePath}` `` (line 273)
  When `KnoxGraphCanvas.tsx:1084` looks up `timelineDiffMap.get(node.id) ?? null`, every `codeNode`, `fileNode`, and file `circleNode` misses and gets `diffState = null`. The test `graphAtlasEffects.test.ts:81-82` asserts the wrong key format (`codefile:src/db.rs`), hiding the bug.
- **Minimal fix:** Key the diff map by normalized file/symbol path (without prefix) and resolve `node.data.filePath` (or strip the `codefile:<proj>:` / `file:<proj>:` / `codesym:<proj>:` prefix) in `KnoxGraphCanvas.tsx:1084`.

---

## High

### 2. Dragging nodes in `exploded` mode causes runaway ±180px position drift
- **Files:**
  - `ui/src/components/graph/KnoxGraphCanvas/KnoxGraphCanvas.tsx:1097-1102`
  - `ui/src/hooks/useLivePhysics.ts:342-386`
- **Failure scenario:** In `exploded` mode, `displayNodes` adds `yOffset` (`+180` for code nodes, `-180` for action/decision nodes) on top of `node.position.y`. Neither `onNodesChange` nor `useLivePhysics`'s `onNodeDragStart`/`onNodeDrag`/`onNodeDragStop` subtracts `yOffset` before storing the position back into `nodes` and `simNode.y`/`simNode.fy`. On the next render, `displayNodes` adds **another** `±180px`. Every drag tick/drop compounds the offset, flinging nodes off-screen and permanently corrupting their stored positions even after returning to `flat` mode.
- **Minimal fix:** Un-apply `yOffset` before storing positions in wrapped `onNodesChange` and `onNodeDrag*` handlers (or apply/remove the plane offset once in a `planeMode` transition effect so `nodes` holds authoritative coordinates).

### 3. CSS 3D perspective on `.knox-plane-stage` skews React Flow hit-testing, drags, pointer physics, and tilts UI chrome
- **Files:**
  - `ui/src/globals.css:651-662`
  - `ui/src/components/graph/KnoxGraphCanvas/KnoxGraphCanvas.tsx:1363-1415, 464-480`
- **Failure scenario:** `.knox-plane-stage` wraps the entire `<ReactFlow>` component and applies `perspective(1400px) rotateX(24deg) rotateZ(-7deg) scale(0.93)` (isometric) or `rotateX(32deg) rotateZ(-10deg) scale(0.88)` (exploded).
  1. React Flow drag deltas and `screenToFlowPosition` assume an un-rotated 2D plane; dragging feels skewed relative to the cursor and `clientToWorld` feeds distorted coordinates into `useLivePhysics`'s pointer repulsion field.
  2. `<Controls>` and `<GraphMiniMap>` live inside `<ReactFlow>`, so they are 3D-tilted, foreshortened, and scaled down along with the graph.
- **Minimal fix:** Move the 3D transform to `.react-flow__viewport` only (leaving `<Controls>` and `<GraphMiniMap>` flat), and disable pointer repulsion when `planeMode !== "flat"`.

### 4. `GraphPhysicsControls` overlaps `TemporalSlider` at narrower viewports
- **Files:**
  - `ui/src/components/graph/GraphPhysicsControls.tsx:24`
  - `ui/src/components/graph/TemporalSlider.tsx:47`
  - `ui/src/components/graph/KnoxGraphCanvas/KnoxGraphCanvas.tsx:1417`
- **Failure scenario:** `GraphPhysicsControls` is hard-coded at `bottom-[74px]` (`z-10`). `TemporalSlider` uses `flex-wrap` inside `w-[min(740px,calc(100%-160px))]` (`z-20`). At narrower widths (e.g. `<900px` or with a side panel open), `TemporalSlider` wraps to 2 rows (~105–120px from bottom), completely covering the Live Physics / Shake buttons.
- **Minimal fix:** Render both components inside one bottom-centered `flex flex-col items-center gap-2` container (`absolute bottom-3 left-1/2 -translate-x-1/2 z-20`) so they stack dynamically regardless of wrapping.

### 5. Reduced-motion violations (`handleSelectTraceNode` and stale dep in `buildAndLayoutGraph`)
- **Files:**
  - `ui/src/components/graph/KnoxGraphCanvas/KnoxGraphCanvas.tsx:157-162`
  - `ui/src/components/graph/KnoxGraphCanvas/KnoxGraphCanvas.tsx:922-928, 946-967`
- **Failure scenario:** `handleSelectTraceNode` hardcodes `duration: 380` instead of `reducedMotion ? 0 : 380`. Separately, `buildAndLayoutGraph`'s `useEffect` reads `reducedMotion` for initial `fitView` duration without including `reducedMotion` in its dependency array.
- **Minimal fix:** Use `duration: reducedMotion ? 0 : 380` in `handleSelectTraceNode` (adding `reducedMotion` to its deps) and add `reducedMotion` via a ref in the build effect.

---

## Medium

### 6. Full O(N+E) node/edge cloning on every hover defeats `React.memo`
- **Files:** `ui/src/components/graph/KnoxGraphCanvas/KnoxGraphCanvas.tsx:1072-1122, 1139-1193`
- **Failure scenario:** On every `onNodeMouseEnter`/`Leave` with 500–1200 nodes, `displayNodes` and `displayEdges` map over **all** nodes and edges, allocating new wrapper and `data` objects for every element. This defeats `React.memo` on `ActionNode`, `CircleNode`, `CodeNode`, and `CausalEdge`.
- **Minimal fix:** Only clone node/edge objects whose computed flags (`isHoverHot`, `isAtlasDimmed`, `className`, `hopIndex`, `diffState`, `allowFlowDots`, `isPinned`) actually change (and preserve object identity otherwise).

### 7. Timeline autoplay triggers a full graph re-layout on every step
- **Files:** `ui/src/components/graph/KnoxGraphCanvas/KnoxGraphCanvas.tsx:669, 943, 250-264`
- **Failure scenario:** `asOfTimestamp` is in `buildSig` and the rebuild effect deps, and the cleanup clears `lastBuildSigRef.current = ""`. During autoplay (1450ms cadence), every tick re-runs `applyLayout` (ELK/Dagre/D3/Radial) even though only node/edge visibility/opacity changes.
- **Minimal fix:** Move `asOfTimestamp` filtering/fading out of the layout effect or keep positions preserved across timeline steps so autoplay never re-runs ELK/Dagre/D3/Radial.

### 8. Double-dimming makes non-focused nodes nearly invisible (~10–12% effective opacity)
- **Files:**
  - `ui/src/globals.css:580-583` (`.react-flow__node.knox-atlas-dim { opacity: 0.34 !important; }`)
  - `ui/src/components/graph/ActionNode.tsx:169` (`opacity-30`)
  - `ui/src/components/graph/CircleNode.tsx:148` (`opacity-30`)
  - `ui/src/components/graph/CodeNode.tsx:39` (`opacity-35`)
- **Failure scenario:** Opacity multiplies on nested elements: `0.34 * 0.30 ≈ 0.102` (ActionNode/CircleNode) and `0.34 * 0.35 ≈ 0.119` (CodeNode). Context nodes vanish during hover/pin focus.
- **Minimal fix:** Dim in **one** place only (remove the inner `isAtlasDimmed` opacity class so `.react-flow__node.knox-atlas-dim` owns the single `0.34` fade).

### 9. `CausalEdge` subscribes to full `useViewport()` in every edge instance
- **Files:** `ui/src/components/graph/CausalEdge.tsx:66`
- **Failure scenario:** Every visible edge re-renders on every pan/zoom frame solely to evaluate `zoom >= 0.65`, recomputing `getBezierPath` and `computeFlowDotPhase` across hundreds of edges.
- **Minimal fix:** Replace `useViewport()` with a boolean store selector: `useStore((s) => s.transform[2] >= 0.65)`.

### 10. `ImpactRadiusOverlay` labels total 0..3-hop count on the 1-hop ring
- **Files:**
  - `ui/src/components/graph/ImpactRadiusOverlay.tsx:62`
  - `ui/src/components/graph/KnoxGraphCanvas/KnoxGraphCanvas.tsx:1405`
- **Failure scenario:** `impactDistances.size` includes the focus node itself (hop 0) plus all nodes up to hop 3, yet `ImpactRadiusOverlay` renders `` `1 hop · ${reachCount} in reach` `` on the `hop === 1` circle.
- **Minimal fix:** Pass `reachCount={Math.max(0, impactDistances.size - 1)}` (excluding self) and label per-hop counts accurately (`${hop} hop · ${count}` or total reach on the outermost ring).

### 11. State setter side effects inside pure React state updaters
- **Files:** `ui/src/components/graph/KnoxGraphCanvas/KnoxGraphCanvas.tsx:256-259, 266-274`
- **Failure scenario:** Autoplay calls `setIsTimelinePlaying(false)` inside `setAsOfTimestamp`'s updater, and `handleToggleTimelinePlay` calls `setAsOfTimestamp(...)` inside `setIsTimelinePlaying`'s updater. Under React StrictMode updaters run twice, causing unpredictable double updates.
- **Minimal fix:** Move sibling `setState` calls out of the updater callbacks (compute next timestamp before calling `setAsOfTimestamp`/`setIsTimelinePlaying`).

### 12. Unused `symbols` field on `MinimalTimedAction`
- **Files:** `ui/src/components/graph/KnoxGraphCanvas/graphAtlasEffects.ts:11`
- **Failure scenario:** `MinimalTimedAction` declares `symbols?: string[]`, which `computeTimelineDiffStates` never reads, so symbol nodes never get diff rings.
- **Minimal fix:** Populate normalized symbol keys in `computeTimelineDiffStates` and match them in `KnoxGraphCanvas.tsx`.

### 13. Stacked glow rings on active trace nodes
- **Files:**
  - `ui/src/globals.css:538-545`
  - `ui/src/components/graph/ActionNode.tsx:164`
- **Failure scenario:** `.react-flow__node.knox-trace-active` puts a pulsing green `box-shadow` on the outer React Flow node wrapper while `ActionNode` also adds `knox-atlas-focus-ring-success` (`box-shadow` + `ring-2`) on the inner face.
- **Minimal fix:** Rely on `.react-flow__node.knox-trace-active` for trace focus (keep `knox-atlas-focus-ring*` for selected/pinned/hover states).

---

## Low / Nit

14. **Duplicate reduced-motion CSS rules** — `ui/src/globals.css:614-649` and `664-673` duplicate identical rules under `.knox-reduced-motion` and `@media (prefers-reduced-motion: reduce)`.
15. **Keyboard accessibility gaps:**
    - `ui/src/components/graph/CircleNode.tsx:151-155` has `role="button" tabIndex={0}` and `onClick`, but no `onKeyDown` handler for `Enter`/`Space`.
    - `ui/src/components/graph/CodeNode.tsx:30-41` is clickable to pin bridges (`cursor-pointer`), but lacks `role="button"`, `tabIndex`, `aria-label`, and `aria-pressed`.
16. **Potential `RangeError` in `TemporalSlider`** — `ui/src/components/graph/TemporalSlider.tsx:41` calls `new Date(value).toISOString().slice(0, 10)` without guarding `Number.isFinite(value)`.
17. **Node dimension mismatch** — `ui/src/hooks/useGraphLayout.ts:34-39` defines `projectRootNode: 340×140`, `fileNode: 220×48`, `circleNode: 90×90`, while `graphNodeDimensions.ts:4-8` and `useLivePhysics.ts:43-50` define `288×150`, `200×32`, `80×96`.
18. **Test coverage gaps:**
    - `graphAtlasEffects.test.ts:81-82` asserts `codefile:src/db.rs` without project prefix (masks Critical #1).
    - No tests for `computeTimelineDiffStates` with project-prefixed IDs or `symbols`.
    - No tests for `computeRadialWheelPositions` with missing layers or file-kind `circleNode`.
    - No tests for `computeIsometricPlaneOffset` on `circleNode` (`kind: "file"` vs `"action"`) or `subsystemClusterNode`.
    - No tests for `bucketTimelineTicks` when `minTs === maxTs` or duplicate timestamps.
