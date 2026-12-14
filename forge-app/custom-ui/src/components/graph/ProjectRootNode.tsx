import { memo } from 'react';
import { Handle, Position } from '@xyflow/react';
import { FolderGit2 } from 'lucide-react';

export interface ProjectRootNodeData {
  name: string;
  projectKey: string;
  actionCount: number;
  fileCount: number;
  isSelected?: boolean;
  [key: string]: unknown;
}

export const ProjectRootNode = memo(({ data }: { data: ProjectRootNodeData }) => {
  return (
    <div
      className={[
        'w-72 select-none rounded-md border bg-[var(--card)] p-3.5 transition-colors',
        data.isSelected
          ? 'border-[var(--primary)] ring-1 ring-[var(--primary)]/40'
          : 'border-[var(--border)] hover:border-[var(--primary)]/50',
      ].join(' ')}
    >
      <div className="flex items-center gap-2.5">
        <div className="flex size-8 shrink-0 items-center justify-center rounded-md border border-[var(--border)] bg-[var(--muted)]/60 text-[var(--primary)]">
          <FolderGit2 className="size-4" aria-hidden />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-xs font-semibold text-[var(--foreground)]">
              {data.name}
            </span>
            <span className="rounded-full border border-[var(--border)] bg-[var(--muted)]/50 px-1.5 py-0.5 font-mono text-[10px] text-[var(--muted-foreground)]">
              Project
            </span>
          </div>
          <p className="truncate font-mono text-[10px] text-[var(--muted-foreground)]">
            {data.projectKey} Knowledge Graph
          </p>
        </div>
      </div>

      <div className="mt-2.5 grid grid-cols-2 gap-2 border-t border-[var(--rule)] pt-2 font-mono text-[11px]">
        <div className="flex flex-col items-center rounded border border-[var(--rule)] bg-[var(--raised)]/50 py-1.5">
          <span className="tabular-nums font-medium text-[var(--foreground)]">
            {data.actionCount}
          </span>
          <span className="text-[10px] text-[var(--muted-foreground)]">Decisions</span>
        </div>
        <div className="flex flex-col items-center rounded border border-[var(--rule)] bg-[var(--raised)]/50 py-1.5">
          <span className="tabular-nums font-medium text-[var(--foreground)]">
            {data.fileCount}
          </span>
          <span className="text-[10px] text-[var(--muted-foreground)]">Files</span>
        </div>
      </div>

      <Handle
        type="source"
        position={Position.Bottom}
        className="!size-2.5 !border-2 !border-[var(--background)] !bg-[var(--primary)]"
      />
    </div>
  );
});

ProjectRootNode.displayName = 'ProjectRootNode';
