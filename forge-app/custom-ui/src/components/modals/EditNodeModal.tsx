import React, { useEffect, useState } from 'react';
import {
  Code2,
  Edit3,
  FileCode2,
  GitBranch,
  Lock,
  Plus,
  Save,
  Tag,
  X,
} from 'lucide-react';
import type { KnoxCapabilities } from '../../../../src/domain/authPolicy';
import type {
  DecisionKind,
  DecisionSignificance,
  KnoxDecision,
} from '../../../../src/domain/types';
import type { KnoxUiPort } from '../../services/port';
import type { ToastVariant } from '../layout/shellState';
import { useOptionalKnoxWorkspace } from '../../context/KnoxWorkspace';

export interface EditNodeModalProps {
  isOpen: boolean;
  decision: KnoxDecision | null;
  projectKey?: string;
  bridge?: KnoxUiPort;
  capabilities?: KnoxCapabilities;
  onClose: () => void;
  onSaved?: (decision: KnoxDecision) => void;
  onToast?: (message: string, variant?: ToastVariant) => void;
}

export interface SubmitEditNodeInput {
  mode: 'edit' | 'supersede';
  projectKey: string;
  decisionId: string;
  actor?: string;
  summary: string;
  kind: DecisionKind;
  significance: DecisionSignificance;
  rationale: string;
  contextSummary: string;
  rejectedAlternatives: string[];
  files: string[];
  tags: string[];
  symbols: string[];
}

export async function submitEditNode(
  bridge: KnoxUiPort,
  input: SubmitEditNodeInput,
): Promise<KnoxDecision> {
  const summary = input.summary.trim();
  if (!summary) {
    throw new Error('Summary cannot be empty');
  }

  if (input.mode === 'supersede') {
    return bridge.recordDecision({
      projectKey: input.projectKey,
      actor: input.actor || 'human',
      kind: input.kind,
      summary,
      rationale: input.rationale.trim() || null,
      contextSummary: input.contextSummary.trim() || null,
      rejectedAlternatives: input.rejectedAlternatives,
      files: input.files,
      tags: input.tags,
      symbols: input.symbols,
      significance: input.significance,
      supersedesId: input.decisionId,
    });
  }

  return bridge.updateDecision({
    projectKey: input.projectKey,
    id: input.decisionId,
    summary,
    kind: input.kind,
    significance: input.significance,
    rationale: input.rationale.trim() || null,
    contextSummary: input.contextSummary.trim() || null,
    rejectedAlternatives: input.rejectedAlternatives,
    files: input.files,
    tags: input.tags,
    symbols: input.symbols,
  });
}

const KIND_OPTIONS: DecisionKind[] = ['decide', 'doubt', 'guardrail', 'note'];

interface ChipListFieldProps {
  label: string;
  values: string[];
  onChange: (next: string[]) => void;
  placeholder: string;
  icon?: React.ReactNode;
  mono?: boolean;
  pill?: boolean;
  resetKey?: string;
}

const ChipListField: React.FC<ChipListFieldProps> = ({
  label,
  values,
  onChange,
  placeholder,
  icon,
  mono = true,
  pill = false,
  resetKey,
}) => {
  const [draft, setDraft] = useState('');

  useEffect(() => {
    setDraft('');
  }, [resetKey]);

  const addDraft = () => {
    const trimmed = draft.trim();
    if (!trimmed) return;
    if (!values.includes(trimmed)) onChange([...values, trimmed]);
    setDraft('');
  };

  return (
    <div className="space-y-1.5">
      <span className="text-overline">{label}</span>
      <div className="flex gap-1.5">
        <input
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              addDraft();
            }
          }}
          placeholder={placeholder}
          className={`h-7 flex-1 rounded border border-[var(--border)] bg-[var(--background)] px-2 text-xs text-[var(--foreground)] ${mono ? 'font-mono' : ''}`}
        />
        <button
          type="button"
          onClick={addDraft}
          aria-label={`Add ${label}`}
          className="cursor-pointer rounded border border-[var(--border)] bg-[var(--raised)] px-2.5 text-[var(--foreground)] hover:bg-[var(--muted)]"
        >
          <Plus className="size-3.5" />
        </button>
      </div>
      <div className="flex flex-wrap gap-1">
        {values.map((item) => (
          <span
            key={item}
            className={`inline-flex items-center gap-1 border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 text-[11px] ${pill ? 'rounded-full' : 'rounded'} ${mono ? 'font-mono' : ''}`}
          >
            {icon}
            {item}
            <button
              type="button"
              onClick={() => onChange(values.filter((x) => x !== item))}
              aria-label={`Remove ${item}`}
              className="cursor-pointer text-[var(--muted-foreground)] hover:text-[var(--danger)]"
            >
              <X className="size-3" />
            </button>
          </span>
        ))}
      </div>
    </div>
  );
};

export const EditNodeModal: React.FC<EditNodeModalProps> = ({
  isOpen,
  decision,
  projectKey: projectKeyProp,
  bridge: bridgeProp,
  capabilities: capabilitiesProp,
  onClose,
  onSaved,
  onToast: onToastProp,
}) => {
  const workspace = useOptionalKnoxWorkspace();
  const projectKey = projectKeyProp ?? workspace?.projectKey ?? '';
  const bridge = bridgeProp ?? workspace?.port;
  if (!bridge) {
    throw new Error('EditNodeModal requires a KnoxWorkspaceProvider or bridge prop');
  }
  const capabilities = capabilitiesProp ?? workspace?.effectiveCapabilities;
  const onToast = onToastProp ?? workspace?.showToast;
  const canMutate = capabilities?.canMutateDecisions ?? true;
  const [mode, setMode] = useState<'edit' | 'supersede'>('edit');
  const [summary, setSummary] = useState(() => decision?.summary ?? '');
  const [kind, setKind] = useState<DecisionKind>(() => decision?.kind ?? 'decide');
  const [significance, setSignificance] = useState<DecisionSignificance>(
    () => decision?.significance ?? 'major',
  );
  const [rationale, setRationale] = useState(() => decision?.rationale ?? '');
  const [contextSummary, setContextSummary] = useState(() => decision?.contextSummary ?? '');
  const [rejectedAlternatives, setRejectedAlternatives] = useState<string[]>(
    () => [...(decision?.rejectedAlternatives ?? [])],
  );
  const [files, setFiles] = useState<string[]>(() => [...(decision?.files ?? [])]);
  const [tags, setTags] = useState<string[]>(() => [...(decision?.tags ?? [])]);
  const [symbols, setSymbols] = useState<string[]>(() => [...(decision?.symbols ?? [])]);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (!decision) return;
    setMode('edit');
    setSummary(decision.summary);
    setKind(decision.kind);
    setSignificance(decision.significance ?? 'major');
    setRationale(decision.rationale ?? '');
    setContextSummary(decision.contextSummary ?? '');
    setRejectedAlternatives([...decision.rejectedAlternatives]);
    setFiles([...decision.files]);
    setTags([...decision.tags]);
    setSymbols([...(decision.symbols ?? [])]);
  }, [decision, isOpen]);

  if (!isOpen || !decision) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canMutate) return;
    if (!summary.trim()) {
      onToast?.('Summary cannot be empty', 'error');
      return;
    }
    setIsSubmitting(true);
    try {
      const saved = await submitEditNode(bridge, {
        mode,
        projectKey,
        decisionId: decision.id,
        actor: decision.actor,
        summary,
        kind,
        significance,
        rationale,
        contextSummary,
        rejectedAlternatives,
        files,
        tags,
        symbols,
      });
      onSaved?.(saved);
      void workspace?.refresh();
      onToast?.(
        mode === 'supersede'
          ? 'New decision recorded and previous version superseded'
          : 'Decision updated',
        'success',
      );
      onClose();
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Failed to save decision', 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Edit or Supersede Decision"
      onKeyDown={(e) => {
        if (e.key === 'Escape') onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--overlay)] p-4"
    >
      <form
        onSubmit={handleSubmit}
        className="flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--card)] shadow-md"
      >
        <div className="flex items-center justify-between border-b border-[var(--border)] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Edit3 className="size-4 text-[var(--primary)]" aria-hidden />
            <h2 className="text-sm font-semibold text-[var(--foreground)]">
              {mode === 'supersede' ? 'Supersede Decision' : 'Edit Decision'}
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

        <div className="flex-1 space-y-4 overflow-y-auto p-5 text-xs">
          {!canMutate && (
            <div className="flex items-center gap-2 rounded-md border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-[11px] text-[var(--muted-foreground)]">
              <Lock className="size-3.5 shrink-0" aria-hidden />
              <span>Read-only ({capabilities?.role ?? 'viewer'}): editing or superseding decisions is disabled.</span>
            </div>
          )}
          {/* Edit vs Supersede Toggle */}
          <div className="grid grid-cols-2 gap-2 rounded-md border border-[var(--border)] bg-[var(--background)] p-1">
            <button
              type="button"
              onClick={() => setMode('edit')}
              className={[
                'cursor-pointer rounded py-1.5 font-medium transition-colors',
                mode === 'edit'
                  ? 'bg-[var(--primary)] text-[var(--primary-foreground)]'
                  : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]',
              ].join(' ')}
            >
              Edit In-Place
            </button>
            <button
              type="button"
              onClick={() => setMode('supersede')}
              className={[
                'flex cursor-pointer items-center justify-center gap-1 rounded py-1.5 font-medium transition-colors',
                mode === 'supersede'
                  ? 'bg-[var(--warning)] text-black'
                  : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]',
              ].join(' ')}
            >
              <GitBranch className="size-3.5" aria-hidden />
              Supersede with New
            </button>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <label className="space-y-1">
              <span className="text-overline">Kind</span>
              <select
                value={kind}
                onChange={(e) => setKind(e.target.value as DecisionKind)}
                className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono text-xs text-[var(--foreground)]"
              >
                {KIND_OPTIONS.map((k) => (
                  <option key={k} value={k}>
                    {k}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-overline">Significance</span>
              <select
                value={significance}
                onChange={(e) => setSignificance(e.target.value as DecisionSignificance)}
                className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono text-xs text-[var(--foreground)]"
              >
                <option value="major">major</option>
                <option value="minor">minor</option>
              </select>
            </label>
          </div>

          <label className="block space-y-1">
            <span className="text-overline">Summary</span>
            <textarea
              rows={2}
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              className="w-full rounded border border-[var(--border)] bg-[var(--background)] p-2.5 text-xs text-[var(--foreground)]"
              required
            />
          </label>

          <label className="block space-y-1">
            <span className="text-overline">Rationale</span>
            <textarea
              rows={2}
              value={rationale}
              onChange={(e) => setRationale(e.target.value)}
              placeholder="Why was this choice made?"
              className="w-full rounded border border-[var(--border)] bg-[var(--background)] p-2.5 text-xs text-[var(--foreground)]"
            />
          </label>

          <label className="block space-y-1">
            <span className="text-overline">Context Summary</span>
            <input
              type="text"
              value={contextSummary}
              onChange={(e) => setContextSummary(e.target.value)}
              placeholder="Optional background context"
              className="h-8 w-full rounded border border-[var(--border)] bg-[var(--background)] px-2.5 text-xs text-[var(--foreground)]"
            />
          </label>

          <ChipListField
            label="Files"
            values={files}
            onChange={setFiles}
            placeholder="src/adapters/forgeSqlStorage.ts"
            icon={<FileCode2 className="size-3 text-[var(--primary)]" />}
            resetKey={decision.id}
          />

          <ChipListField
            label="Symbols"
            values={symbols}
            onChange={setSymbols}
            placeholder="ForgeSqlStorageAdapter"
            icon={<Code2 className="size-3 text-[var(--primary)]" />}
            resetKey={decision.id}
          />

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <ChipListField
              label="Tags"
              values={tags}
              onChange={setTags}
              placeholder="architecture"
              icon={<Tag className="size-3" />}
              pill
              resetKey={decision.id}
            />

            <ChipListField
              label="Rejected Alternatives"
              values={rejectedAlternatives}
              onChange={setRejectedAlternatives}
              placeholder="Alternative option"
              mono={false}
              resetKey={decision.id}
            />
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[var(--border)] px-5 py-3 text-xs">
          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer rounded border border-[var(--border)] px-3 py-1.5 text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={!canMutate || isSubmitting || !summary.trim()}
            className="flex cursor-pointer items-center gap-1.5 rounded bg-[var(--primary)] px-3.5 py-1.5 font-medium text-[var(--primary-foreground)] hover:bg-[var(--primary-hover)] disabled:opacity-50"
          >
            <Save className="size-3.5" aria-hidden />
            {isSubmitting
              ? 'Saving…'
              : mode === 'supersede'
                ? 'Supersede Decision'
                : 'Save Changes'}
          </button>
        </div>
      </form>
    </div>
  );
};
