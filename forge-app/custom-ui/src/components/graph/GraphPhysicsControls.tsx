import React, { useState } from 'react';
import { ArrowDownUp, ArrowLeftRight, FileCode2, RotateCcw, SlidersHorizontal } from 'lucide-react';
import {
  MAX_NODE_SPACING,
  MIN_NODE_SPACING,
  type LayoutDirection,
} from '../../lib/preferences';

export interface GraphPhysicsControlsProps {
  layoutDirection: LayoutDirection;
  nodeSpacing: number;
  showFileNodes: boolean;
  onChangeLayoutDirection: (direction: LayoutDirection) => void;
  onChangeNodeSpacing: (spacing: number) => void;
  onToggleFileNodes: () => void;
  onReset?: () => void;
  defaultOpen?: boolean;
}

export const GraphPhysicsControls: React.FC<GraphPhysicsControlsProps> = ({
  layoutDirection,
  nodeSpacing,
  showFileNodes,
  onChangeLayoutDirection,
  onChangeNodeSpacing,
  onToggleFileNodes,
  onReset,
  defaultOpen = false,
}) => {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-label="Graph layout & physics controls"
        className={`flex cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] ${
          open
            ? 'border-[var(--primary)] bg-[var(--primary-muted)] text-[var(--foreground)]'
            : 'border-[var(--border)] bg-[var(--card)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
        }`}
      >
        <SlidersHorizontal className="size-3.5" aria-hidden />
        <span>Layout</span>
      </button>

      {open && (
        <div
          role="region"
          aria-label="Graph physics settings"
          className="absolute right-0 top-full z-30 mt-1.5 w-64 rounded-lg border border-[var(--border)] bg-[var(--popover)] p-3 text-xs shadow-md"
        >
          <div className="mb-2.5 flex items-center justify-between">
            <span className="text-overline font-semibold">Layout &amp; Physics</span>
            {onReset && (
              <button
                type="button"
                onClick={onReset}
                className="flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-[var(--muted-foreground)] transition-colors hover:bg-white/[0.05] hover:text-[var(--foreground)]"
              >
                <RotateCcw className="size-3" aria-hidden />
                Reset
              </button>
            )}
          </div>

          <div className="space-y-3">
            <div>
              <span className="mb-1.5 block text-[11px] font-medium text-[var(--muted-foreground)]">
                Flow Direction
              </span>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => onChangeLayoutDirection('TB')}
                  aria-pressed={layoutDirection === 'TB'}
                  className={`flex cursor-pointer items-center justify-center gap-1 rounded border px-2 py-1.5 text-[11px] font-medium transition-colors ${
                    layoutDirection === 'TB'
                      ? 'border-[var(--primary)] bg-[var(--primary-muted)] text-[var(--foreground)]'
                      : 'border-[var(--border)] bg-[var(--card)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
                  }`}
                >
                  <ArrowDownUp className="size-3" aria-hidden />
                  Top → Bottom
                </button>
                <button
                  type="button"
                  onClick={() => onChangeLayoutDirection('LR')}
                  aria-pressed={layoutDirection === 'LR'}
                  className={`flex cursor-pointer items-center justify-center gap-1 rounded border px-2 py-1.5 text-[11px] font-medium transition-colors ${
                    layoutDirection === 'LR'
                      ? 'border-[var(--primary)] bg-[var(--primary-muted)] text-[var(--foreground)]'
                      : 'border-[var(--border)] bg-[var(--card)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
                  }`}
                >
                  <ArrowLeftRight className="size-3" aria-hidden />
                  Left → Right
                </button>
              </div>
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between text-[11px]">
                <label
                  htmlFor="graph-node-spacing"
                  className="font-medium text-[var(--muted-foreground)]"
                >
                  Node Spacing
                </label>
                <span className="font-mono text-[var(--foreground)]">
                  {nodeSpacing.toFixed(1)}x
                </span>
              </div>
              <input
                id="graph-node-spacing"
                type="range"
                min={MIN_NODE_SPACING}
                max={MAX_NODE_SPACING}
                step={0.1}
                value={nodeSpacing}
                onChange={(e) => onChangeNodeSpacing(Number(e.target.value))}
                className="w-full accent-[var(--primary)]"
              />
            </div>

            <div className="border-t border-[var(--border)] pt-2.5">
              <button
                type="button"
                role="switch"
                aria-checked={showFileNodes}
                onClick={onToggleFileNodes}
                className="flex w-full cursor-pointer items-center justify-between rounded-md border border-[var(--border)] bg-[var(--card)] px-2.5 py-1.5 text-left transition-colors hover:border-[var(--primary)]/50"
              >
                <span className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--foreground)]">
                  <FileCode2 className="size-3.5 text-[var(--primary)]" aria-hidden />
                  Show File Nodes
                </span>
                <span
                  className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] ${
                    showFileNodes
                      ? 'bg-[var(--primary-muted)] text-[var(--primary)]'
                      : 'bg-[var(--muted)] text-[var(--muted-foreground)]'
                  }`}
                >
                  {showFileNodes ? 'ON' : 'OFF'}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
