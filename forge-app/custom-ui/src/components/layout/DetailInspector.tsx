import React from 'react';
import { FileCode2, PanelRightClose, Tag, User, X } from 'lucide-react';
import type { KnoxDecision } from '../../../../src/domain/types';

export interface DetailInspectorProps {
  decision: KnoxDecision | null;
  onClose: () => void;
  /** Optional slot for T-B8 rich ActionDetail actions */
  children?: React.ReactNode;
}

const KIND_STYLES: Record<KnoxDecision['kind'], string> = {
  decide: 'border-[#4a8ad6]/40 bg-[rgba(74,138,214,0.14)] text-[#79b8ff]',
  doubt: 'border-[#d9a441]/40 bg-[rgba(217,164,65,0.14)] text-[#e3b341]',
  guardrail: 'border-[#e5566f]/40 bg-[rgba(229,86,111,0.14)] text-[#f47067]',
  note: 'border-[#44a282]/40 bg-[rgba(68,162,130,0.14)] text-[#56d364]',
};

export const DetailInspector: React.FC<DetailInspectorProps> = ({
  decision,
  onClose,
  children,
}) => {
  if (!decision) return null;

  return (
    <>
      <button
        type="button"
        aria-label="Close inspector overlay"
        className="fixed inset-0 top-11 z-30 cursor-pointer bg-[var(--overlay)] xl:hidden"
        onClick={onClose}
      />
      <aside
        aria-label="Detail inspector"
        className="fixed right-0 top-11 bottom-0 z-40 flex w-[min(100vw-3.5rem,24rem)] shrink-0 flex-col overflow-hidden border-l border-[var(--border)] bg-[var(--sidebar)] xl:static xl:top-auto xl:bottom-auto xl:h-full xl:w-96"
      >
        <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-[var(--border)] px-3">
          <div className="flex min-w-0 items-center gap-2">
            <PanelRightClose className="size-4 shrink-0 text-[var(--primary)]" aria-hidden />
            <span className="truncate text-xs font-semibold text-[var(--foreground)]">
              Decision Inspector
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close inspector"
            className="cursor-pointer rounded-sm p-1 text-[var(--muted-foreground)] transition-colors hover:bg-[var(--muted)] hover:text-[var(--foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-4 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`rounded border px-2 py-0.5 font-mono text-[11px] uppercase ${KIND_STYLES[decision.kind]}`}
            >
              {decision.kind}
            </span>
            {decision.issueKey && (
              <span className="rounded border border-[var(--border)] bg-[var(--card)] px-2 py-0.5 font-mono text-[11px] text-[var(--foreground)]">
                {decision.issueKey}
              </span>
            )}
            <span className="rounded border border-[var(--border)] bg-[var(--card)] px-2 py-0.5 font-mono text-[11px] text-[var(--muted-foreground)]">
              {decision.isCurrent ? 'Current' : 'Superseded'}
            </span>
          </div>

          <div>
            <h2 className="text-sm font-semibold leading-snug text-[var(--foreground)]">
              {decision.summary}
            </h2>
            <div className="mt-1.5 flex items-center gap-2 text-[11px] text-[var(--muted-foreground)]">
              <User className="size-3.5" aria-hidden />
              <span className="font-mono">{decision.actor}</span>
              <span>·</span>
              <span>{new Date(decision.createdAt).toLocaleDateString()}</span>
            </div>
          </div>

          {decision.rationale && (
            <section className="space-y-1 rounded-md border border-[var(--border)] bg-[var(--card)] p-3">
              <div className="text-overline">Rationale</div>
              <p className="leading-relaxed text-[var(--foreground)]">{decision.rationale}</p>
            </section>
          )}

          {decision.rejectedAlternatives.length > 0 && (
            <section className="space-y-1.5">
              <div className="text-overline">Rejected Alternatives</div>
              <ul className="space-y-1">
                {decision.rejectedAlternatives.map((alt) => (
                  <li
                    key={alt}
                    className="rounded border border-[var(--border-subtle)] bg-[var(--card)] px-2.5 py-1.5 text-[var(--muted-foreground)]"
                  >
                    {alt}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {decision.files.length > 0 && (
            <section className="space-y-1.5">
              <div className="text-overline">Files</div>
              <ul className="space-y-1">
                {decision.files.map((file) => (
                  <li
                    key={file}
                    className="flex items-center gap-1.5 rounded border border-[var(--border-subtle)] bg-[var(--card)] px-2.5 py-1 font-mono text-[11px] text-[var(--foreground)]"
                  >
                    <FileCode2 className="size-3.5 shrink-0 text-[var(--primary)]" aria-hidden />
                    <span className="truncate">{file}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {decision.tags.length > 0 && (
            <section className="space-y-1.5">
              <div className="text-overline">Tags</div>
              <div className="flex flex-wrap gap-1.5">
                {decision.tags.map((tag) => (
                  <span
                    key={tag}
                    className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--card)] px-2 py-0.5 font-mono text-[11px] text-[var(--muted-foreground)]"
                  >
                    <Tag className="size-3" aria-hidden />
                    {tag}
                  </span>
                ))}
              </div>
            </section>
          )}

          {children}
        </div>
      </aside>
    </>
  );
};
