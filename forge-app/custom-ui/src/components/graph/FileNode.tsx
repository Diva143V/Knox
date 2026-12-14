import { memo } from 'react';
import { Handle, Position } from '@xyflow/react';
import { FileCode2 } from 'lucide-react';

export interface FileNodeData {
  filePath: string;
  count: number;
  isDimmed?: boolean;
  [key: string]: unknown;
}

export const FileNode = memo(({ data }: { data: FileNodeData }) => {
  const shortName = data.filePath.split(/[/\\]/).pop() || data.filePath;

  return (
    <div
      title={data.filePath}
      className={[
        'flex cursor-default select-none items-center gap-2 rounded-md border border-[var(--plan)]/35 bg-[var(--card)] px-2.5 py-1.5 font-mono text-xs text-[var(--foreground)] transition-colors hover:border-[var(--plan)]/70',
        data.isDimmed ? 'opacity-25' : '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <Handle
        type="target"
        position={Position.Top}
        className="!size-2 !border !border-[var(--background)] !bg-[var(--plan)]"
      />
      <FileCode2 className="size-3.5 shrink-0 text-[var(--plan)]" aria-hidden />
      <span className="max-w-[160px] truncate">{shortName}</span>
      <span className="shrink-0 rounded-sm border border-[var(--plan)]/25 bg-[var(--plan)]/15 px-1 py-0.5 font-mono text-[10px] text-[var(--plan)]">
        {data.count}
      </span>
      <Handle
        type="source"
        position={Position.Bottom}
        className="!size-2 !border !border-[var(--background)] !bg-[var(--plan)]"
      />
    </div>
  );
});

FileNode.displayName = 'FileNode';
