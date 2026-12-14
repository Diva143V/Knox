import React, { memo } from 'react';
import { Handle, Position } from '@xyflow/react';
import {
  FileCode2,
  FolderGit2,
  HelpCircle,
  Scale,
  ShieldAlert,
  StickyNote,
} from 'lucide-react';
import type { KnoxDecision } from '../../../../src/domain/types';

export interface CircleNodeData {
  kind: 'project' | 'file' | 'action';
  title: string;
  subtitle?: string;
  decision?: KnoxDecision;
  isDimmed?: boolean;
  isHighlighted?: boolean;
  isSelected?: boolean;
  onSelect?: (decision: KnoxDecision) => void;
  [key: string]: unknown;
}

interface VisualStyle {
  border: string;
  bg: string;
  text: string;
  ring: string;
  diameter: number;
  Icon: React.ComponentType<{ className?: string }>;
}

function getVisual(kind: CircleNodeData['kind'], decision?: KnoxDecision): VisualStyle {
  if (kind === 'project') {
    return {
      border: 'border-[var(--primary)]/60',
      bg: 'bg-[var(--primary)]/15',
      text: 'text-[var(--primary)]',
      ring: 'ring-[var(--primary)]',
      diameter: 52,
      Icon: FolderGit2,
    };
  }
  if (kind === 'file') {
    return {
      border: 'border-[var(--border)]',
      bg: 'bg-[var(--muted)]/60',
      text: 'text-[var(--muted-foreground)]',
      ring: 'ring-[var(--muted-foreground)]',
      diameter: 36,
      Icon: FileCode2,
    };
  }

  switch (decision?.kind) {
    case 'decide':
      return {
        border: 'border-[#4a8ad6]/70',
        bg: 'bg-[rgba(74,138,214,0.16)]',
        text: 'text-[#79b8ff]',
        ring: 'ring-[#4a8ad6]',
        diameter: 44,
        Icon: Scale,
      };
    case 'doubt':
      return {
        border: 'border-[#d9a441]/70',
        bg: 'bg-[rgba(217,164,65,0.16)]',
        text: 'text-[#e3b341]',
        ring: 'ring-[#d9a441]',
        diameter: 44,
        Icon: HelpCircle,
      };
    case 'guardrail':
      return {
        border: 'border-[#e5566f]/70',
        bg: 'bg-[rgba(229,86,111,0.16)]',
        text: 'text-[#f47067]',
        ring: 'ring-[#e5566f]',
        diameter: 44,
        Icon: ShieldAlert,
      };
    default:
      return {
        border: 'border-[#44a282]/70',
        bg: 'bg-[rgba(68,162,130,0.16)]',
        text: 'text-[#56d364]',
        ring: 'ring-[#44a282]',
        diameter: 40,
        Icon: StickyNote,
      };
  }
}

export const CircleNode = memo(({ data }: { data: CircleNodeData }) => {
  const { kind, title, subtitle, decision, isDimmed, isHighlighted, isSelected, onSelect } = data;
  const visual = getVisual(kind, decision);
  const Icon = visual.Icon;

  const handleActivate = () => {
    if (kind === 'action' && decision) {
      onSelect?.(decision);
    }
  };

  return (
    <div
      role={kind === 'action' ? 'button' : undefined}
      tabIndex={kind === 'action' ? 0 : undefined}
      aria-label={title}
      aria-pressed={kind === 'action' ? Boolean(isSelected) : undefined}
      onClick={(e) => {
        e.stopPropagation();
        handleActivate();
      }}
      onKeyDown={(e) => {
        if (kind === 'action' && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          e.stopPropagation();
          handleActivate();
        }
      }}
      className={[
        'group relative flex select-none flex-col items-center justify-center focus-visible:outline-none',
        kind === 'action' ? 'cursor-pointer' : 'cursor-default',
        isDimmed && !isSelected && !isHighlighted ? 'opacity-25 transition-opacity' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      style={{ width: visual.diameter + 48, minHeight: visual.diameter + 34 }}
    >
      <Handle
        type="target"
        position={Position.Top}
        className="!size-2 !border !border-[var(--background)] !bg-[var(--primary)]"
      />

      <div
        style={{ width: visual.diameter, height: visual.diameter }}
        className={[
          'flex items-center justify-center rounded-full border transition-transform duration-150 group-hover:scale-105',
          visual.border,
          visual.bg,
          visual.text,
          isSelected ? `ring-2 ${visual.ring} ring-offset-2 ring-offset-[var(--background)]` : '',
          isHighlighted && !isSelected ? 'ring-2 ring-[var(--primary)] scale-110' : '',
        ]
          .filter(Boolean)
          .join(' ')}
      >
        <Icon className="size-4" aria-hidden />
      </div>

      <span className="mt-1 max-w-[116px] truncate rounded bg-[var(--background)]/85 px-1.5 py-0.5 text-center text-[10px] font-medium text-[var(--foreground)]">
        {title}
      </span>
      {subtitle && (
        <span className="max-w-[100px] truncate font-mono text-[9px] text-[var(--muted-foreground)]">
          {subtitle}
        </span>
      )}

      <Handle
        type="source"
        position={Position.Bottom}
        className="!size-2 !border !border-[var(--background)] !bg-[var(--primary)]"
      />
    </div>
  );
});

CircleNode.displayName = 'CircleNode';
