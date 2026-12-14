import React from 'react';
import { MiniMap, useNodesInitialized } from '@xyflow/react';

export const GraphMiniMap: React.FC<{ visible: boolean }> = ({ visible }) => {
  const initialized = useNodesInitialized();
  if (!visible || !initialized) return null;

  return (
    <MiniMap
      position="bottom-right"
      nodeColor={(n) =>
        n.type === 'circleNode'
          ? 'var(--warning)'
          : n.type === 'actionNode'
            ? 'var(--primary)'
            : 'var(--plan)'
      }
      maskColor="rgba(13, 17, 23, 0.78)"
      className="!bottom-3 !right-3 !m-0 !border !border-[var(--border)] !bg-[var(--card)] !shadow-sm"
      style={{ width: 176, height: 116 }}
      pannable
      zoomable
    />
  );
};
