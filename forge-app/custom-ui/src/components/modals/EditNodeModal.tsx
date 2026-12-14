import React, { useEffect, useState } from 'react';
import {
  Code2,
  Edit3,
  FileCode2,
  GitBranch,
  Plus,
  Save,
  Tag,
  X,
} from 'lucide-react';
import type {
  DecisionKind,
  DecisionSignificance,
  KnoxDecision,
} from '../../../../src/domain/types';
import type { KnoxUiPort } from '../../services/port';
import type { ToastVariant } from '../layout/shellState';

export interface EditNodeModalProps {
  isOpen: boolean;
  decision: KnoxDecision | null;
  projectKey: string;
  bridge: KnoxUiPort;
  onClose: () => void;
  onSaved: (decision: KnoxDecision) => void;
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

export const EditNodeModal: React.FC<EditNodeModalProps> = ({
  isOpen,
  decision,
  projectKey,
  bridge,
  onClose,
  onSaved,
  onToast,
}) => {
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
  const [newAlt, setNewAlt] = useState('');
  const [files, setFiles] = useState<string[]>(() => [...(decision?.files ?? [])]);
  const [newFile, setNewFile] = useState('');
  const [tags, setTags] = useState<string[]>(() => [...(decision?.tags ?? [])]);
  const [newTag, setNewTag] = useState('');
  const [symbols, setSymbols] = useState<string[]>(() => [...(decision?.symbols ?? [])]);
  const [newSymbol, setNewSymbol] = useState('');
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
    setNewAlt('');
    setNewFile('');
    setNewTag('');
    setNewSymbol('');
  }, [decision, isOpen]);

  if (!isOpen || !decision) return null;

  const appendUnique = (
    value: string,
    list: string[],
    setList: React.Dispatch<React.SetStateAction<string[]>>,
    clear: () => void,
  ) => {
    const trimmed = value.trim();
    if (!trimmed) return;
    if (!list.includes(trimmed)) setList([...list, trimmed]);
    clear();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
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
      onSaved(saved);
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

          {/* Files */}
          <div className="space-y-1.5">
            <span className="text-overline">Files</span>
            <div className="flex gap-1.5">
              <input
                type="text"
                value={newFile}
                onChange={(e) => setNewFile(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    appendUnique(newFile, files, setFiles, () => setNewFile(''));
                  }
                }}
                placeholder="src/adapters/forgeSqlStorage.ts"
                className="h-7 flex-1 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono text-xs text-[var(--foreground)]"
              />
              <button
                type="button"
                onClick={() => appendUnique(newFile, files, setFiles, () => setNewFile(''))}
                className="cursor-pointer rounded border border-[var(--border)] bg-[var(--raised)] px-2.5 text-[var(--foreground)] hover:bg-[var(--muted)]"
              >
                <Plus className="size-3.5" />
              </button>
            </div>
            <div className="flex flex-wrap gap-1">
              {files.map((f) => (
                <span
                  key={f}
                  className="inline-flex items-center gap-1 rounded border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 font-mono text-[11px]"
                >
                  <FileCode2 className="size-3 text-[var(--primary)]" />
                  {f}
                  <button
                    type="button"
                    onClick={() => setFiles(files.filter((x) => x !== f))}
                    aria-label={`Remove ${f}`}
                    className="cursor-pointer text-[var(--muted-foreground)] hover:text-[var(--danger)]"
                  >
                    <X className="size-3" />
                  </button>
                </span>
              ))}
            </div>
          </div>

          {/* Symbols */}
          <div className="space-y-1.5">
            <span className="text-overline">Symbols</span>
            <div className="flex gap-1.5">
              <input
                type="text"
                value={newSymbol}
                onChange={(e) => setNewSymbol(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    appendUnique(newSymbol, symbols, setSymbols, () => setNewSymbol(''));
                  }
                }}
                placeholder="ForgeSqlStorageAdapter"
                className="h-7 flex-1 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono text-xs text-[var(--foreground)]"
              />
              <button
                type="button"
                onClick={() =>
                  appendUnique(newSymbol, symbols, setSymbols, () => setNewSymbol(''))
                }
                className="cursor-pointer rounded border border-[var(--border)] bg-[var(--raised)] px-2.5 text-[var(--foreground)] hover:bg-[var(--muted)]"
              >
                <Plus className="size-3.5" />
              </button>
            </div>
            <div className="flex flex-wrap gap-1">
              {symbols.map((s) => (
                <span
                  key={s}
                  className="inline-flex items-center gap-1 rounded border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 font-mono text-[11px]"
                >
                  <Code2 className="size-3 text-[var(--primary)]" />
                  {s}
                  <button
                    type="button"
                    onClick={() => setSymbols(symbols.filter((x) => x !== s))}
                    aria-label={`Remove ${s}`}
                    className="cursor-pointer text-[var(--muted-foreground)] hover:text-[var(--danger)]"
                  >
                    <X className="size-3" />
                  </button>
                </span>
              ))}
            </div>
          </div>

          {/* Tags & Rejected Alternatives */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <span className="text-overline">Tags</span>
              <div className="flex gap-1">
                <input
                  type="text"
                  value={newTag}
                  onChange={(e) => setNewTag(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      appendUnique(newTag, tags, setTags, () => setNewTag(''));
                    }
                  }}
                  placeholder="architecture"
                  className="h-7 flex-1 rounded border border-[var(--border)] bg-[var(--background)] px-2 font-mono text-xs text-[var(--foreground)]"
                />
                <button
                  type="button"
                  onClick={() => appendUnique(newTag, tags, setTags, () => setNewTag(''))}
                  className="cursor-pointer rounded border border-[var(--border)] bg-[var(--raised)] px-2"
                >
                  <Plus className="size-3.5" />
                </button>
              </div>
              <div className="flex flex-wrap gap-1">
                {tags.map((t) => (
                  <span
                    key={t}
                    className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 font-mono text-[11px]"
                  >
                    <Tag className="size-3" />
                    {t}
                    <button
                      type="button"
                      onClick={() => setTags(tags.filter((x) => x !== t))}
                      className="cursor-pointer text-[var(--muted-foreground)] hover:text-[var(--danger)]"
                    >
                      <X className="size-3" />
                    </button>
                  </span>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <span className="text-overline">Rejected Alternatives</span>
              <div className="flex gap-1">
                <input
                  type="text"
                  value={newAlt}
                  onChange={(e) => setNewAlt(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      appendUnique(
                        newAlt,
                        rejectedAlternatives,
                        setRejectedAlternatives,
                        () => setNewAlt(''),
                      );
                    }
                  }}
                  placeholder="Alternative option"
                  className="h-7 flex-1 rounded border border-[var(--border)] bg-[var(--background)] px-2 text-xs text-[var(--foreground)]"
                />
                <button
                  type="button"
                  onClick={() =>
                    appendUnique(
                      newAlt,
                      rejectedAlternatives,
                      setRejectedAlternatives,
                      () => setNewAlt(''),
                    )
                  }
                  className="cursor-pointer rounded border border-[var(--border)] bg-[var(--raised)] px-2"
                >
                  <Plus className="size-3.5" />
                </button>
              </div>
              <div className="flex flex-wrap gap-1">
                {rejectedAlternatives.map((alt) => (
                  <span
                    key={alt}
                    className="inline-flex items-center gap-1 rounded border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 text-[11px]"
                  >
                    {alt}
                    <button
                      type="button"
                      onClick={() =>
                        setRejectedAlternatives(rejectedAlternatives.filter((x) => x !== alt))
                      }
                      className="cursor-pointer text-[var(--muted-foreground)] hover:text-[var(--danger)]"
                    >
                      <X className="size-3" />
                    </button>
                  </span>
                ))}
              </div>
            </div>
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
            disabled={isSubmitting || !summary.trim()}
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
