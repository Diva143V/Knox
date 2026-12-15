import React, { useEffect, useRef, useState } from 'react';
import {
  FileCode2,
  GitCommit,
  HelpCircle,
  Lock,
  MessageSquare,
  Plus,
  Sparkles,
  X,
} from 'lucide-react';
import type { KnoxCapabilities } from '../../../../src/domain/authPolicy';
import type {
  DecisionKind,
  DecisionSignificance,
  KnoxDecision,
} from '../../../../src/domain/types';
import { KIND_BADGE_STYLES } from '../../lib/kindStyles';
import type { KnoxUiPort } from '../../services/port';
import type { ToastVariant } from '../layout/shellState';
import { useOptionalKnoxWorkspace } from '../../context/KnoxWorkspace';

export type ThoughtCategory =
  | 'doubt'
  | 'minor_decision'
  | 'major_decision'
  | 'thought';

export interface QuickThoughtModalProps {
  isOpen: boolean;
  projectKey?: string;
  bridge?: KnoxUiPort;
  initialSummary?: string;
  capabilities?: KnoxCapabilities;
  onClose: () => void;
  onSaved?: (decision: KnoxDecision) => void;
  onToast?: (message: string, variant?: ToastVariant) => void;
}

export interface SubmitQuickThoughtInput {
  projectKey: string;
  category: ThoughtCategory;
  summary: string;
  contextSummary?: string;
  filesInput?: string;
}

const CATEGORY_TO_KIND: Record<
  ThoughtCategory,
  { kind: DecisionKind; significance: DecisionSignificance }
> = {
  doubt: { kind: 'doubt', significance: 'major' },
  minor_decision: { kind: 'decide', significance: 'minor' },
  major_decision: { kind: 'decide', significance: 'major' },
  thought: { kind: 'note', significance: 'minor' },
};

export async function submitQuickThought(
  bridge: KnoxUiPort,
  input: SubmitQuickThoughtInput,
): Promise<KnoxDecision> {
  const summary = input.summary.trim();
  if (!summary) {
    throw new Error('Summary cannot be empty');
  }

  const files = (input.filesInput ?? '')
    .split(/[,;\s]+/)
    .map((f) => f.trim())
    .filter(Boolean);

  const mapped = CATEGORY_TO_KIND[input.category];

  return bridge.recordDecision({
    projectKey: input.projectKey,
    actor: 'human',
    kind: mapped.kind,
    significance: mapped.significance,
    summary,
    contextSummary: input.contextSummary?.trim() || null,
    files,
  });
}

const CATEGORIES: Array<{
  id: ThoughtCategory;
  label: string;
  desc: string;
  Icon: typeof HelpCircle;
  accent: string;
}> = [
  {
    id: 'doubt',
    label: 'Open Question',
    desc: 'Unresolved technical question or blocker to verify',
    Icon: HelpCircle,
    accent: KIND_BADGE_STYLES.doubt,
  },
  {
    id: 'minor_decision',
    label: 'Minor Choice',
    desc: 'Localized implementation or naming choice',
    Icon: GitCommit,
    accent: 'border-[var(--border)] bg-[var(--raised)] text-[var(--foreground)]',
  },
  {
    id: 'major_decision',
    label: 'Major Decision',
    desc: 'System contract, dependency, or boundary decision',
    Icon: Sparkles,
    accent: KIND_BADGE_STYLES.decide,
  },
  {
    id: 'thought',
    label: 'Context Note',
    desc: 'Rationale, prompt context, or exploration note',
    Icon: MessageSquare,
    accent: KIND_BADGE_STYLES.note,
  },
];

export const QuickThoughtModal: React.FC<QuickThoughtModalProps> = ({
  isOpen,
  projectKey: projectKeyProp,
  bridge: bridgeProp,
  initialSummary,
  capabilities: capabilitiesProp,
  onClose,
  onSaved,
  onToast: onToastProp,
}) => {
  const workspace = useOptionalKnoxWorkspace();
  const projectKey = projectKeyProp ?? workspace?.projectKey ?? '';
  const bridge = bridgeProp ?? workspace?.port;
  if (!bridge) {
    throw new Error('QuickThoughtModal requires a KnoxWorkspaceProvider or bridge prop');
  }
  const capabilities = capabilitiesProp ?? workspace?.effectiveCapabilities;
  const onToast = onToastProp ?? workspace?.showToast;
  const canMutate = capabilities?.canMutateDecisions ?? true;
  const [category, setCategory] = useState<ThoughtCategory>('doubt');
  const [summary, setSummary] = useState(initialSummary ?? '');
  const [contextSummary, setContextSummary] = useState('');
  const [filesInput, setFilesInput] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (isOpen) {
      if (initialSummary) {
        setSummary(initialSummary);
      }
      const t = setTimeout(() => textareaRef.current?.focus(), 40);
      return () => clearTimeout(t);
    }
    setCategory('doubt');
    setSummary('');
    setContextSummary('');
    setFilesInput('');
    return undefined;
  }, [isOpen, initialSummary]);

  if (!isOpen) return null;

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!canMutate || !summary.trim()) return;
    setIsSubmitting(true);
    try {
      const created = await submitQuickThought(bridge, {
        projectKey,
        category,
        summary,
        contextSummary,
        filesInput,
      });
      onSaved?.(created);
      void workspace?.refresh();
      onToast?.(
        category === 'doubt'
          ? 'Open technical doubt recorded'
          : 'Thought recorded in knowledge graph',
        'success',
      );
      onClose();
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Failed to record thought', 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Record Cognitive Thought or Doubt"
      onKeyDown={(e) => {
        if (e.key === 'Escape') onClose();
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          void handleSubmit();
        }
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--overlay)] p-4"
    >
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-lg overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--card)] shadow-md"
      >
        <div className="flex items-center justify-between border-b border-[var(--border)] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Plus className="size-4 text-[var(--primary)]" aria-hidden />
            <h2 className="text-sm font-semibold text-[var(--foreground)]">
              Record Thought or Doubt
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="cursor-pointer rounded p-1 text-[var(--muted-foreground)] hover:bg-[var(--muted)] hover:text-[var(--foreground)]"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="space-y-4 p-5 text-xs">
          {!canMutate && (
            <div className="flex items-center gap-2 rounded-md border border-[#d9a441]/40 bg-[rgba(217,164,65,0.12)] px-3 py-2 text-[11px] text-[#e3b341]">
              <Lock className="size-3.5 shrink-0" aria-hidden />
              <span>Read-only ({capabilities?.role ?? 'viewer'}): recording thoughts or doubts is disabled.</span>
            </div>
          )}
          <div className="grid grid-cols-2 gap-2">
            {CATEGORIES.map((cat) => {
              const Icon = cat.Icon;
              const active = category === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setCategory(cat.id)}
                  aria-pressed={active}
                  className={[
                    'flex cursor-pointer flex-col gap-1 rounded-md border p-2.5 text-left transition-colors',
                    active
                      ? `${cat.accent} ring-1 ring-[var(--primary)]/50`
                      : 'border-[var(--border)] bg-[var(--background)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]',
                  ].join(' ')}
                >
                  <div className="flex items-center gap-1.5 font-medium">
                    <Icon className="size-3.5" aria-hidden />
                    <span>{cat.label}</span>
                  </div>
                  <span className="text-[11px] opacity-80">{cat.desc}</span>
                </button>
              );
            })}
          </div>

          <label className="block space-y-1">
            <span className="text-overline">Thought / Question</span>
            <textarea
              ref={textareaRef}
              rows={3}
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              placeholder="What architectural decision, doubt, or note should Knox remember?"
              className="w-full rounded border border-[var(--border)] bg-[var(--background)] p-2.5 text-xs text-[var(--foreground)]"
              required
            />
          </label>

          <label className="block space-y-1">
            <span className="text-overline">Context (optional)</span>
            <input
              type="text"
              value={contextSummary}
              onChange={(e) => setContextSummary(e.target.value)}
              placeholder="e.g. Reviewing resolver auth boundary"
              className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2.5 text-xs text-[var(--foreground)]"
            />
          </label>

          <label className="block space-y-1">
            <span className="flex items-center gap-1 text-overline">
              <FileCode2 className="size-3" aria-hidden />
              Affected Files (comma-separated, optional)
            </span>
            <input
              type="text"
              value={filesInput}
              onChange={(e) => setFilesInput(e.target.value)}
              placeholder="src/adapters/forgeSqlStorage.ts, src/domain/decisionEngine.ts"
              className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2.5 font-mono text-xs text-[var(--foreground)]"
            />
          </label>
        </div>

        <div className="flex items-center justify-between border-t border-[var(--border)] px-5 py-3 text-xs">
          <span className="font-mono text-[11px] text-[var(--muted-foreground)]">
            ⌘/Ctrl + Enter to submit
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="cursor-pointer rounded border border-[var(--border)] px-3 py-1.5 text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSubmitting || !summary.trim() || !canMutate}
              className="cursor-pointer rounded bg-[var(--primary)] px-3.5 py-1.5 font-medium text-[var(--primary-foreground)] hover:bg-[var(--primary-hover)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isSubmitting ? 'Recording…' : 'Record'}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};
