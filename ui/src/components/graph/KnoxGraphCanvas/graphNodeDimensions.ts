import type { Node } from "@xyflow/react";

const NODE_DIMENSIONS: Record<string, { width: number; height: number }> = {
  projectRootNode: { width: 288, height: 150 },
  actionNode: { width: 240, height: 130 },
  fileNode: { width: 200, height: 32 },
  circleNode: { width: 80, height: 96 },
  codeNode: { width: 220, height: 84 },
  subsystemClusterNode: { width: 200, height: 52 },
};

export function withNodeDimensions(list: Node[]): Node[] {
  return list.map((node) => {
    const dims = NODE_DIMENSIONS[node.type ?? ""];
    if (!dims) return node;
    const width = node.width ?? dims.width;
    const height = node.height ?? dims.height;
    // Seed `measured` too: React Flow derives its bounds (and the minimap
    // viewBox) from measured sizes, and NaN bounds reach the SVG before its
    // ResizeObserver has run. These sizes are authoritative for our nodes.
    const measured =
      node.measured?.width === width && node.measured?.height === height
        ? node.measured
        : { width, height };
    return { ...node, width, height, measured };
  });
}
