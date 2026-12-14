import { memo } from 'react';
import { Handle, Position } from '@xyflow/react';
import {
  FileCode2,
  Scale,
  HelpCircle,
  ShieldAlert,
  StickyNote,
  CheckCircle2,
  ShieldOff,
} from 'lucide-react';
import type { DecisionKind, KnoxDecision } from '../../../../src/domain/types';

export interface ActionNodeData {
  decision: KnoxDecision;
  isHighlighted?: boolean;
  isDimmed?: boolean;
  isSelected?: boolean;
  onSelect?: (decision: KnoxDecision) => void;
  [key: string]: unknown;
}

const KIND_STYLE: Record<
  DecisionKind,
  { border: string; badge: string; ring: string; Icon: typeof Scale }
> = {
  decide: {
    border: 'border-[#4a8ad6]/45 hover:border-[#4a8ad6]/80',
    badge: 'border-[#4a8ad6]/40 bg-[rgba(74,138,214,0.14)] text-[#79b8ff]',
    ring: 'ring-[#4a8ad6]',
    Icon: Scale,
  },
  doubt: {
    border: 'border-[#d9a441]/45 hover:border-[#d9a441]/80',
    badge: 'border-[#d9a441]/40 bg-[rgba(217,164,65,0.14)] text-[#e3b341]',
    ring: 'ring-[#d9a441]',
    Icon: HelpCircle,
  },
  guardrail: {
    border: 'border-[#e5566f]/45 hover:border-[#e5566f]/80',
    badge: 'border-[#e5566f]/40 bg-[rgba(229,86,111,0.14)] text-[#f47067]',
    ring: 'ring-[#e5566f]',
    Icon: ShieldAlert,
  },
  note: {
    border: 'border-[#44a282]/45 hover:border-[#44a282]/80',
    badge: 'border-[#44a282]/40 bg-[rgba(68,162,130,0.14)] text-[#56d364]',
    ring: 'ring-[#44a282]',
    Icon: StickyNote,
  },
};

export const ActionNode = memo(({ data }: { data: ActionNodeData }) => {
  const { decision, isHighlighted, isDimmed, isSelected, onSelect } = data;
  const style = KIND_STYLE[decision.kind];
  const KindIcon = style.Icon;
  const firstFile = decision.files[0]
    ? decision.files[0].split(/[/\\]/).pop() || decision.files[0]
    : null;
  const dateStr = new Date(decision.createdAt).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
  });

  const handleActivate = () => {
    onSelect?.(decision);
  };

  return (
    <div
      role="button"
      tabIndex={0}
      aria-pressed={Boolean(isSelected)}
      aria-label={`${decision.kind} by ${decision.actor}: ${decision.summary}`}
      onClick={(e) => {
        e.stopPropagation();
        handleActivate();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          e.stopPropagation();
          handleActivate();
        }
      }}
      className={[
        'w-[244px] cursor-pointer select-none rounded-md border bg-[var(--card)] p-2.5 text-left transition-all duration-150',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]',
        style.border,
        isSelected ? `ring-2 ${style.ring} border-transparent` : '',
        isHighlighted && !isSelected
          ? 'ring-2 ring-[var(--primary)] border-[var(--primary)]/70 scale-[1.02]'
          : '',
        isDimmed && !isSelected && !isHighlighted ? 'opacity-25' : '',
        !decision.isCurrent ? 'opacity-70' : '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <Handle
        type="target"
        position={Position.Top}
        className="!size-2.5 !border-2 !border-[var(--background)] !bg-[var(--primary)]"
      />

      <div className="flex items-center justify-between gap-1.5">
        <span
          className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[10px] uppercase ${style.badge}`}
        >
          <KindIcon className="size-3 shrink-0" aria-hidden />
          {decision.kind}
        </span>

        <div className="flex items-center gap-1 font-mono text-[10px] text-[var(--muted-foreground)]">
          {decision.issueKey && (
            <span className="rounded border border-[var(--border)] bg-[var(--raised)] px-1.5 py-0.5 text-[var(--foreground)]">
              {decision.issueKey}
            </span>
          )}
          <span className="truncate max-w-[84px]">{decision.actor}</span>
        </div>
      </div>

      <p className="mt-2 line-clamp-2 text-xs font-medium leading-snug text-[var(--foreground)]">
        {decision.summary}
      </p>

      <div className="mt-2 flex items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-1.5 font-mono text-[10px] text-[var(--muted-foreground)]">
        {firstFile ? (
          <span className="flex min-w-0 items-center gap-1 truncate" title={decision.files[0]}>
            <FileCode2 className="size-3 shrink-0 text-[var(--primary)]" aria-hidden />
            <span className="truncate">{firstFile}</span>
            {decision.files.length > 1 && (
              <span className="shrink-0 text-[var(--muted-foreground)]">
                +{decision.files.length - 1}
              </span>
            )}
          </span>
        ) : (
          <span className="truncate">{decision.tags[0] ? `#${decision.tags[0]}` : 'no files'}</span>
        )}

        <span className="flex shrink-0 items-center gap-1">
          {decision.kind === 'doubt' && decision.isResolved && (
            <CheckCircle2 className="size-3 text-[var(--success)]" aria-label="Resolved" />
          )}
          {decision.waivedBy && (
            <ShieldOff className="size-3 text-[var(--warning)]" aria-label="Waived" />
          )}
          <span>{dateStr}</span>
        </span>
      </div>

      <Handle
        type="source"
        position={Position.Bottom}
        className="!size-2.5 !border-2 !border-[var(--background)] !bg-[var(--primary)]"
      />
    </div>
  );
});

ActionNode.displayName = 'ActionNode';
