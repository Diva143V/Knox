import React from "react";
import { MiniMap, useNodesInitialized } from "@xyflow/react";

export const GraphMiniMap: React.FC<{ visible: boolean }> = ({ visible }) => {
  const initialized = useNodesInitialized();
  if (!visible || !initialized) return null;
  return (
    <MiniMap
      position="bottom-right"
      nodeColor={(n) =>
        n.type === "circleNode"
          ? "var(--warning)"
          : n.type === "actionNode"
          ? "var(--primary)"
          : "var(--plan)"
      }
      maskColor="color-mix(in oklch, var(--background) 80%, transparent)"
      className="!shadow-sm !m-0 !bottom-3 !right-3"
      // Numeric sizes only: MiniMap divides its bounding box by these values to
      // derive the viewBox, so a CSS min()/vh string yields NaN for every bound.
      style={{ width: 176, height: 116 }}
      pannable
      zoomable
    />
  );
};
