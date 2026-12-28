# Graph Atlas Prototype Animations — Research & Codebase Mapping

> **Status:** Research findings (primary-source audit)  
> **Sources audited:**  
> - Prototypes: `C:\Users\Diwa\Downloads\graph-atlas-prototypes (1)\` (`index.html`, `kg-dual-view-01.html` – `kg-dual-view-20.html`)  
> - Knox UI & docs: `d:\Knox\ui\src\**`, `d:\Knox\docs\UI_UX_REDESIGN_BRIEF.md`, `d:\Knox\docs\adr\0004-hybrid-native-treesitter-code-layer.md`, `d:\Knox\GLOSSARY.md`

---

## 1. Executive Summary

All 20 HTML prototypes in `graph-atlas-prototypes (1)` share **one unified Canvas2D rendering and animation engine** (no CSS `@keyframes`, no external animation libraries, no `stroke-dashoffset` CSS animations). They differ only by `V` (1–20), `mapKind` (5 spatial families), layout math, and overlay annotations.

Meanwhile, Knox's live Knowledge Graph (`d:\Knox\ui\src\components\graph\`) runs on **`@xyflow/react` `^12.4.2`** with DOM/HTML node components, SVG edges (`CausalEdge.tsx`), three layout engines (`elkjs`, `@dagrejs/dagre`, `d3-force`), a continuous live physics hook (`useLivePhysics.ts`), and a CSS-first motion policy (`docs/UI_UX_REDESIGN_BRIEF.md:215-223`, `ui/src/globals.css`).

**Core takeaway:** Rather than replacing React Flow or adding JS animation dependencies, the prototype animations map cleanly onto **SVG + CSS + lightweight `requestAnimationFrame` / React Flow viewport transitions** inside the existing `@xyflow/react` architecture — while respecting Knox's existing `knox-fx` toggle, `prefers-reduced-motion` media query, and `.knox-reduced-motion` class override.

---

## 2. Prototype Animation Inventory (Primary Sources)

### 2.1 Structural Families Across All 20 Prototypes

Every prototype shares the same core engine (`frame`, `curve`, `glow`, `backdrop`, `drawKnox`, `bridges`, `causal`, `solve`, `play`/`seek`).

| `mapKind` | Prototypes (count) | Line count family | Spatial / Motion Signature |
|---|---|---|---|
| `communities` | `01`, `06`, `09`, `16`, `17`, `19`, `20` (7) | 1602 L | Clustered module communities, soft radial glows, organic harmonic boundaries, isometric plane explode/compact (`17`), lens expansion (`06`), temporal diff rings (`09`), storyboard frame stepping (`20`) |
| `globe` | `02`, `10`, `13` (3) | 1451 L | Interactive 3D sphere projection (`yaw`/`pitch` drag rotation), depth-sorted node scale/opacity, orbiting satellite shells (`10`), concentric hop-depth reach rings (`13`) |
| `treemap` | `03`, `05`, `12` (3) | 1664 L | Weighted nested module rectangles with linear gradient washes, shared interactive minimap viewport sync (`05`), query highlight dimming (`12`) |
| `radial` | `04`, `14`, `18` (3) | 1626 L | Rotatable polar hierarchy wheel (`turn = yaw + pitch * 0.65`), bundled Bezier chords through center, anchor × event matrix (`14`), clockwise session clock sweep (`18`) |
| `levels` | `07`, `08`, `11`, `15` (4) | 1615 L | Dependency layer tracks, causal chain path trace (`07`), architecture drift conflict band (`08`), parallel event rails (`11`), main vs review fork lanes (`15`) |

*Evidence:* `index.html:166-187`; line counts and `const mapKind=` declarations in `kg-dual-view-01.html` through `kg-dual-view-20.html`.

### 2.2 Exact Animation Mechanics Found in Prototypes

1. **Traveling Bezier Flow Particles (`flows` loop)**
   - **Source:** `kg-dual-view-01.html:781-786`, `1126-1137` (same line signatures in `02`, `03`, `04`, `07`, etc.)
   - **Offscreen backdrop caching:** Draws static graph once when `dirty === true`, snapshots pixels to an offscreen `<canvas>` (`cache` via `copy.drawImage(graph, 0, 0)`), then each animation frame blits the cached image and draws only the moving dots (`c.drawImage(cache, 0, 0, W, H)`).
   - **Loop cadence:** `requestAnimationFrame(frame)` gated at `ms - lastFrame >= 32` (~30 fps cap).
   - **Visibility gating:** Paused via `IntersectionObserver` (`visible = es[0].isIntersecting`, line `1446` in `02`, `1659` in `03`, `1621` in `04`, `1610` in `07`).
   - **Dot motion formula:**
     - Cubic Bezier sampling: `xyz(k, t) = a[k]*(1-t)^3 + 3*t*(1-t)^2*c1[k] + 3*t^2*(1-t)*c2[k] + t^3*b[k]`
     - Parameter progression: `t = (ms * 0.00022 + phase) % 1` (period ≈ **4.545 s** per cycle)
     - Deterministic stagger phase: `phase = Math.abs(b.y + a.x) * 0.004`
     - Appearance: `glow(x, y, 8, '#d0beff', 0.72)` halo + `2.25px` radius `#f6f0ff` core dot.
     - Occlusion guard: `if (hitAt(x, y)) continue;` skips dots passing behind node/label hitboxes.
     - Motion gate: `if (flow && layers.Motion && !preview)` where `layers.Motion = !reduced` (`reduced = matchMedia('(prefers-reduced-motion: reduce)').matches`).

2. **Edge Hierarchy & Halo Layering (`bridges` & `causal`)**
   - **Source:** `kg-dual-view-01.html:780-865`
   - **Bridge edges (Code ↔ Event):** Cubic horizontal S-curves (`c1.x = n.x + dx*0.46`, `c2.x = p.x - dx*0.44`) with 4 visual tiers:
     - `strong` (selected/direct): linear gradient `node.color → #d5c1ff (or #74e9d0 in trace) → event.color`, `7px` wide translucent under-glow (`+ '18'`), `2.1px` solid core, **flow dot enabled**.
     - `hot` (hover/related): `1.38px` dashed `[6, 5]`, alpha `0x79` (`0x96` in trace), **flow dot enabled** on most views.
     - `show`: `1px` dashed `[4, 6]`, alpha `0x50`.
     - Inactive: `1px` dashed `[4, 6]`, alpha `0x12`.
   - **Causal edges (Event → Event):** Slightly alternating quadratic-feel S-curves (`bend = a % 2 ? -0.11 : 0.11`), arrow head placed outside target node radius. Traced chain uses `9px` `#5ddcbd28` halo + `2.6px` `#70e1ce` core + **flow dot enabled**.
   - **Drift/Conflict edges (View 08):** `#ff8499` / `#ff8a9d` edge & region border highlighting decision ↔ doubt mismatch; resolves to mint `#68e4ca` once timeline crosses fix event.

3. **Node Glow, Concentric Selection Rings & Dimming (`communityPaint`, `globe`, `drawKnox`)**
   - **Source:** `kg-dual-view-01.html:750-776`, `915-990`, `1090-1125`
   - **Additive blend for dense code links:** `globalCompositeOperation = 'lighter'` in `globe()`.
   - **Soft radial glows:** `glow(x, y, r * 4, color, alpha)` behind active/file/hub nodes and event nodes (`selHere` glow radius `66`, alpha `0.27`; `hi` glow radius `41`, alpha `0.16`).
   - **Concentric focus ring stack:** outer halo disc (`r + 3.3`, dark fill `#121626`, colored stroke `1.4px`) → primary ring (`r`, `col`, `#f3efff` stroke `1.3px`) → inner specular dot (`r * 0.5`, `#f3f7ff`).
   - **Non-matching fade:** `globalAlpha = 0.47` for inactive events during lens/trace/temporal/query/branch/cluster modes.
   - **Node cards vs cosmos orbs:** `cards` mode (`128×51px` rounded rect, `1.8px` `#f2edff` active border) vs `cosmos` mode (`r = 16–23px` circular orb with concentric ring and glyph).

4. **Temporal Replay & Diff Encodings (Views `01`–`20`, especially `09` & `18`)**
   - **Source:** `kg-dual-view-01.html:1407-1421`, `960-970`, `1050-1080`
   - **Autoplay cadence:** `setInterval(..., 1450)` stepping `seek(current + 1)` from `0` to `12`, stopping at latest.
   - **Scrubber ticks:** Color-coded dots per event type; future ticks use `.tick.later { opacity: 0.42 }`.
   - **Temporal diff rings (`09`):** Baseline references ringed `#8cb5ff`, post-baseline new references ringed `#65f8d3`, dropped/unreferenced muted `#879fc9`.
   - **Session clock (`18`):** 55 radial minute ticks around event ring; elapsed ticks lit `#9994da` vs remaining `#414857`, with a hand line from center to current event node.

5. **Interactive Spatial Animations**
   - **3D Globe & Orbital Shells (`02`, `10`, `13`):** Drag updates `yaw`/`pitch` (`dx / r * 1.4`); depth `z` drives size `0.94 + 0.36*z` and alpha `0.68 + 0.31*z`; satellite shells (`10`) tilt ellipse axes dynamically with `pitch`.
   - **Radial Wheel (`04`, `14`, `18`):** `turn = yaw + pitch * 0.65`, bundled Bezier chords arching through wheel center.
   - **Isometric Stacked Planes (`17`):** `Exploded` vs `Compact` vertical plane separation (`±64` px offset).
   - **Impact Radius Rings (`13`):** 1–3 concentric dashed hop rings (`#77f4df`, `#aa96ff`, `#81bfff`), emphasized when `i === hops` (`[6, 4]` vs `[2, 4]`).
   - **Constrained Relaxation (`solve`):** 30 spring iterations + 16 AABB overlap-resolution passes keeping labels/nodes collision-free within bounds.
   - **CSS transitions & reduced motion:** `button { transition: background-color .15s }`, modal `#veil { backdrop-filter: blur(5px) }`, `@media(prefers-reduced-motion:reduce){*{transition:none!important}}`. **No CSS `@keyframes`** exist in any prototype.

6. **Gallery Preview Performance Pattern (`index.html`)**
   - **Source:** `index.html:196-225`
   - `ResizeObserver` computes `--zoom` scale factor per container width.
   - `IntersectionObserver` (`rootMargin: '320px 0px'`) mounts/unmounts off-screen preview iframes to cap memory.

---

## 3. Existing Knox Knowledge Graph Inventory (Primary Sources)

### 3.1 Architecture & Dependencies
- `ui/package.json:14-27`: `@xyflow/react ^12.4.2`, `@dagrejs/dagre ^3.1.3`, `d3-force ^3.0.0`, `elkjs ^0.9.3`, `lucide-react ^1.16.0`, `zustand ^5.0.3`, `react ^19.0.0`, `tailwindcss ^4.0.9`.
- `ui/src/components/graph/KnoxGraphCanvas/KnoxGraphCanvas.tsx:1174-1208`: Renders `<ReactFlow>` with 6 custom node types (`projectRootNode`, `actionNode`, `fileNode`, `circleNode`, `codeNode`, `subsystemClusterNode`), 1 edge type (`causalEdge`), `onlyRenderVisibleElements`, manual viewport culling (`cullGraphToViewport` in `graphViewport.ts`), `<Background variant="dots" />`, `<Controls />`, and `<GraphMiniMap />`.
- `ui/src/hooks/useGraphLayout.ts`: ELK (`layered`), Dagre (`TB`), D3 Force (220 ticks), Grid.
- `ui/src/hooks/useLivePhysics.ts:217-267`: Continuous `d3-force` simulation time-gated to `>= 12ms` per tick (no `rAF`), writing velocity heat `--knox-heat` directly onto `.react-flow__node[data-id]` DOM elements.

### 3.2 Existing Animations & Reduced-Motion State in Knox
- `ui/src/globals.css:397-423`: Defines 3 obsidian `@keyframes`:
  - `knox-globe-turn` — **unused** (not bound to any selector)
  - `knox-sheen-sweep` — **unused** (`.knox-fx .obsidian-sheen` is `display: none` at `L451`)
  - `knox-rim-orbit` — **active** on `.knox-fx .obsidian-orbit::before` (`8s linear infinite`)
- `ui/src/globals.css:521-565`: Defines 2 trace `@keyframes`:
  - `knox-edge-flow` (`stroke-dashoffset: -26`) — **active** on `.knox-edge-active` (`0.9s linear infinite`)
  - `knox-trace-pulse` — **unused** (`.knox-trace-active` uses static box-shadow)
- `ui/src/components/graph/CausalEdge.tsx:64-133`:
  - Uses `getSmoothStepPath` (right-angle stepped lines, unlike prototype smooth cubic Bezier curves).
  - Highlighted edges get `.knox-edge-active` (`strokeDasharray: "8 5"`, `drop-shadow(0 0 6px ...)`) + SVG `<g class="knox-flow-arrows">` with 2 arrowheads animated via `<animateMotion dur="1.5s" begin="0|0.75" repeatCount="indefinite" rotate="auto" />`.
- `ui/src/components/graph/KnoxGraphCanvas/KnoxGraphCanvas.tsx:106-123`, `175-202`:
  - Live event pulse (`4500ms`) + `animate-pulse` in `LiveTraceOverlay.tsx:314`.
  - Duplicated `850ms` path-replay stepper (`setInterval` in `KnoxGraphCanvas.tsx:175` and `setTimeout` in `LiveTraceOverlay.tsx:154,242`).
  - Smooth `fitView` duration `420ms` on trace hop (checks `matchMedia('(prefers-reduced-motion: reduce)')`).

### 3.3 Concrete Gaps Discovered During Audit
1. **Overlay collision:** `GraphPhysicsControls.tsx:22` and the `TemporalSlider` wrapper (`KnoxGraphCanvas.tsx:1209`) both anchor at `bottom-3 left-1/2 -translate-x-1/2`, so `TemporalSlider` overlaps `GraphPhysicsControls`.
2. **Missing reduced-motion parity:**
   - `globals.css:556-565` hides `.knox-flow-arrows` and disables `.knox-edge-active` only under `@media (prefers-reduced-motion: reduce)`, NOT under the in-app `.knox-reduced-motion` class (`globals.css:214-220`).
   - `KnoxGraphCanvas.tsx:194-202` ignores `userSettings.reducedMotion === "on"`.
   - `handleFitView` (`200ms`), `handleRelayout` (`200ms`), initial `fitView` (`250ms`), `handleSelectTraceNode` (`380ms`), and `handleSelectSearchResult` (`600ms`) do not zero duration under reduced motion.
3. **Missing node dimensions:** `graphNodeDimensions.ts` omits `codeNode` and `subsystemClusterNode` (same omission in `useGraphLayout.ts:31-36` and `useLivePhysics.ts:43-48`), causing fallback to action dimensions (`240×130`).
4. **Disconnected settings:** `GraphTab.tsx` writes `userSettings.defaultGraphMode`, `defaultLivePhysics`, `defaultLayoutEngine`, `showFileNodes`, `showLegend`, `showEdgeLabels`, `chargeStrength`, `linkDistance`, `collisionPadding`, none of which `KnoxGraphCanvas.tsx` reads.
5. **Viewport culling only runs on `onMoveEnd`** (`KnoxGraphCanvas.tsx:1182`), not continuously during pan.
6. **No hover cross-highlighting** between Code Layer nodes and Decision Layer nodes (unlike prototypes `01`–`20`, where hovering any file/symbol highlights its linked events and bridge edges).
7. **No Play/Pause replay button** on `TemporalSlider.tsx` (only manual scrubbing).
8. **Design rule constraint (`docs/UI_UX_REDESIGN_BRIEF.md:215-223`):** Prefer CSS/native SVG over new JS animation libraries; honor `prefers-reduced-motion`; avoid distracting decorative brand pulses.

---

## 4. Prototype → Knox Motion Mapping Matrix

| Prototype Animation / Effect | Prototype Source | Knox Target Component | Recommended Implementation (No New Deps) |
|---|---|---|---|
| Cubic Bezier S-curves + under-glow halo | `kg-dual-view-01.html:780-860` | `CausalEdge.tsx` | Use `getBezierPath` (for `bridge`/`causal`/`code` or selectable curve style) + second wide low-opacity SVG `<path>` halo under highlighted/hovered edges |
| Traveling luminous flow dots (`4.5s` staggered phase, hitbox-safe) | `kg-dual-view-01.html:781-786`, `1126-1137` | `CausalEdge.tsx` | SVG `<circle r="2.25">` + radial-glow `<circle r="6" opacity="0.35">` animated via native `<animateMotion dur="4.5s" begin="...s" repeatCount="indefinite" path={edgePath} />` (zero JS `rAF` overhead, GPU-composited by browser SVG engine; gated on `knox-fx` + reduced motion) |
| Hover & selection cross-highlighting (Code ↔ Decision) | `kg-dual-view-01.html:560-615`, `800-830` | `KnoxGraphCanvas.tsx`, `ActionNode.tsx`, `CircleNode.tsx`, `CodeNode.tsx` | Track `hoveredNodeId` (debounced/RAF-safe), compute 1-hop related nodes/edges across `bridge_edges` & `relations`, apply active halo class + dim unrelated nodes (`opacity: 0.32–0.47`, `220ms ease`) |
| Concentric focus ring + soft radial glow | `kg-dual-view-01.html:950-985`, `1095-1120` | `ActionNode.tsx`, `CircleNode.tsx`, `CodeNode.tsx`, `globals.css` | Activate/align `knox-trace-pulse` (or subtle single-pulse entry) + double-ring `box-shadow` using Knox tokens (`--primary`, `--success`, `--warning`, `--danger`) |
| Conflict / architecture drift edge highlight | `kg-dual-view-08.html` (`V===8`) | `CausalEdge.tsx`, `globals.css` | Style `contradicts` edges with `--danger` under-glow + slow pulsing dashed flow when highlighted/selected |
| Temporal timeline autoplay + baseline diff rings | `kg-dual-view-01.html:1407-1421`, `kg-dual-view-09.html` | `TemporalSlider.tsx`, `KnoxGraphCanvas.tsx` | Add Play/Pause + Jump-to-Latest + `1450ms` (configurable) step replay + optional "Compare baseline" ring coloring (`--plan`/`--primary` baseline vs `--success` new after baseline) |
| Hop-depth concentric rings (Impact / Explain) | `kg-dual-view-13.html` (`V===13`) | `KnoxGraphCanvas.tsx`, `LiveTraceOverlay.tsx` | Optional SVG/CSS concentric ring overlay anchored around the selected node during `Explain Node` / `Path Replay` scaled to hop distance |
| `prefers-reduced-motion` + visibility pause | `kg-dual-view-01.html:1446`, `index.html:196-225` | `globals.css`, `KnoxGraphCanvas.tsx`, `useReducedMotion.ts` | Unified helper checking both OS `prefers-reduced-motion` and `.knox-reduced-motion` class; pause SVG `<animateMotion>` and zero `fitView` durations when reduced motion is active or graph tab is hidden |
| Isometric plane separation / Orbital globe / Radial wheel *(Phase 2 optional)* | `kg-dual-view-02,04,10,17.html` | `useGraphLayout.ts` / `KnoxGraphCanvas.tsx` | Optional layout presets (`radial`, `layers`/isometric CSS `perspective` plane split) without replacing React Flow |

---

## 5. Key Trade-offs & Performance Notes

- **Why native SVG `<animateMotion>` instead of a `requestAnimationFrame` Canvas loop?**
  - Knox renders nodes as interactive HTML inside React Flow's transform pane, so edges already live inside React Flow's SVG layer. Native `<animateMotion>` automatically follows pan/zoom/node-drag transforms with zero coordinate re-projection math and zero React re-renders per frame.
  - **Scalability guard:** Only mount `<animateMotion>` flow dots on **active / highlighted / hovered / selected** edges (and optionally capped visible `bridge` edges when zoomed in or count ≤ 40), avoiding hundreds of simultaneous SMIL animations during large repo scans (up to `DEFAULT_CODE_LAYER_MAX_NODES = 1200`).
- **Why keep `globals.css` tokens as primary (with optional Dual-Layer accents)?**
  - Dark/Light themes are both first-class in `ui/src/globals.css:113-207`. Using `var(--primary)`, `var(--success)`, `var(--warning)`, `var(--danger)`, and `color-mix(in srgb, ...)` ensures both themes maintain WCAG contrast automatically.
- **Zero new dependencies:** Matches `docs/UI_UX_REDESIGN_BRIEF.md:221`.
