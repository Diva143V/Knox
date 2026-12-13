import { MarkerType } from "@xyflow/react";

export const GRAPH_MARKERS = {
  follows: { type: MarkerType.ArrowClosed, color: "var(--primary)", width: 16, height: 16 },
  supersedes: { type: MarkerType.ArrowClosed, color: "var(--warning)", width: 16, height: 16 },
  targets: { type: MarkerType.ArrowClosed, color: "var(--plan)", width: 16, height: 16 },
  project: { type: MarkerType.ArrowClosed, color: "var(--info, #38bdf8)", width: 16, height: 16 },
  contains: { type: MarkerType.ArrowClosed, color: "var(--success)", width: 16, height: 16 },
  origin: { type: MarkerType.ArrowClosed, color: "var(--primary)", width: 16, height: 16 },
  depends_on: { type: MarkerType.ArrowClosed, color: "var(--warning)", width: 16, height: 16 },
  implements: { type: MarkerType.ArrowClosed, color: "var(--success)", width: 16, height: 16 },
  verifies: { type: MarkerType.ArrowClosed, color: "var(--plan, #06b6d4)", width: 16, height: 16 },
  relates_to: { type: MarkerType.ArrowClosed, color: "var(--muted-foreground, #94a3b8)", width: 16, height: 16 },
  reverts: { type: MarkerType.ArrowClosed, color: "var(--danger)", width: 16, height: 16 },
} as const;
