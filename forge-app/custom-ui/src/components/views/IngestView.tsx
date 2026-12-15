import React, { useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Download,
  FileCode2,
  FileInput,
  Package,
  Sparkles,
  UploadCloud,
} from 'lucide-react';
import type { KnoxCapabilities } from '../../../../src/domain/authPolicy';
import type { DecisionKind, KnoxDecision } from '../../../../src/domain/types';
import { KIND_BADGE_STYLES } from '../../lib/kindStyles';
import { parseConfluencePageId } from '../../../../src/domain/confluenceUrl';
import type { IngestPreviewPayload, KnoxUiPort } from '../../services/port';
import { useOptionalKnoxWorkspace } from '../../context/KnoxWorkspace';
import type { ToastVariant } from '../layout/shellState';

export const INGEST_TOOL_HINTS = [
  'auto',
  'antigravity',
  'claude',
  'cursor',
  'chatgpt',
  'git',
  'generic',
] as const;

export type IngestToolHint = (typeof INGEST_TOOL_HINTS)[number];
export type IngestTab = 'transcript' | 'jira' | 'confluence' | 'bundle';

const SAMPLE_TRANSCRIPT = `[antigravity] DECIDE: Use Forge SQL for decision storage (src/adapters/forgeSqlStorage.ts)
[antigravity] DOUBT: Should bulk ingest batch Forge SQL statements? (src/domain/ingestEngine.ts)
[security-lead] GUARDRAIL: Never use api.asApp() for user-initiated Jira ticket creation (src/adapters/forgeJiraAdapter.ts)`;

export interface IngestViewProps {
  port?: KnoxUiPort;
  projectKey?: string;
  capabilities?: KnoxCapabilities;
  onIngested?: () => void;
  onSelectDecision?: (decisionId: string) => void;
  onToast?: (message: string, variant?: ToastVariant) => void;
}

export function parseBundleJson(raw: string): Record<string, unknown> {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error('Bundle JSON cannot be empty');
  }
  const parsed: unknown = JSON.parse(trimmed);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Bundle must be a valid JSON object');
  }
  return parsed as Record<string, unknown>;
}

export async function previewIngestAction(
  port: KnoxUiPort,
  projectKey: string,
  raw: string,
  toolHint: IngestToolHint = 'auto',
): Promise<IngestPreviewPayload> {
  const content = raw.trim();
  if (!content) {
    throw new Error('Paste or drop transcript, JSON, or git log content first.');
  }
  return port.previewIngest(projectKey, content, toolHint);
}

export async function commitIngestAction(
  port: KnoxUiPort,
  projectKey: string,
  raw: string,
  toolHint: IngestToolHint = 'auto',
): Promise<IngestPreviewPayload & { storedCount: number }> {
  const content = raw.trim();
  if (!content) {
    throw new Error('Paste or drop transcript, JSON, or git log content first.');
  }
  return port.commitIngest(projectKey, content, toolHint);
}

export async function importConfluenceAdrAction(
  port: KnoxUiPort,
  projectKey: string,
  pageId: string,
): Promise<KnoxDecision> {
  const trimmed = pageId.trim();
  if (!trimmed) {
    throw new Error('Confluence page ID is required.');
  }
  return port.importConfluenceAdr(projectKey, parseConfluencePageId(trimmed));
}

export async function importBundleAction(
  port: KnoxUiPort,
  projectKey: string,
  rawJson: string,
): Promise<{ importedDecisions: number }> {
  const bundle = parseBundleJson(rawJson);
  return port.importBundle(projectKey, bundle);
}

export const IngestView: React.FC<IngestViewProps> = ({
  port: portProp,
  projectKey: projectKeyProp,
  capabilities: capabilitiesProp,
  onIngested: onIngestedProp,
  onSelectDecision,
  onToast: onToastProp,
}) => {
  const workspace = useOptionalKnoxWorkspace();
  const port = portProp ?? workspace?.port;
  const projectKey = projectKeyProp ?? workspace?.projectKey ?? '';
  const capabilities = capabilitiesProp ?? workspace?.effectiveCapabilities;
  const onIngested =
    onIngestedProp ?? (workspace ? () => void workspace.refresh() : undefined);
  const onToast = onToastProp ?? workspace?.showToast;
  if (!port) {
    throw new Error('IngestView requires a KnoxWorkspaceProvider or port prop');
  }
  const canMutate = capabilities?.canMutateDecisions ?? true;
  const [activeTab, setActiveTab] = useState<IngestTab>('transcript');

  // Transcript / Git-log state
  const [rawContent, setRawContent] = useState('');
  const [toolHint, setToolHint] = useState<IngestToolHint>('auto');
  const [isDragging, setIsDragging] = useState(false);
  const [isPreviewing, setIsPreviewing] = useState(false);
  const [isCommitting, setIsCommitting] = useState(false);
  const [preview, setPreview] = useState<IngestPreviewPayload | null>(null);
  const [commitCount, setCommitCount] = useState<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Confluence ADR state
  const [pageId, setPageId] = useState('');
  const [spaceKey, setSpaceKey] = useState('');
  const [isImportingAdr, setIsImportingAdr] = useState(false);
  const [importedAdr, setImportedAdr] = useState<KnoxDecision | null>(null);
  const [confluenceReport, setConfluenceReport] = useState<{
    scannedCount: number;
    storedCount: number;
    dryRun: boolean;
    summaries: string[];
  } | null>(null);

  // Jira Issues / JQL Indexer state
  const [jiraIssueKey, setJiraIssueKey] = useState('');
  const [jiraJql, setJiraJql] = useState('');
  const [isIndexingJira, setIsIndexingJira] = useState(false);
  const [jiraReport, setJiraReport] = useState<{
    scannedCount: number;
    storedCount: number;
    dryRun: boolean;
    summaries: string[];
  } | null>(null);

  // JSON Bundle state
  const [bundleJson, setBundleJson] = useState('');
  const [exportedPreview, setExportedPreview] = useState<string | null>(null);
  const [isExporting, setIsExporting] = useState(false);
  const [isImportingBundle, setIsImportingBundle] = useState(false);
  const [bundleImportedCount, setBundleImportedCount] = useState<number | null>(null);

  const [error, setError] = useState<string | null>(null);

  const handleFileRead = async (file: File) => {
    try {
      const text = await file.text();
      setRawContent(text);
      setPreview(null);
      setCommitCount(null);
      setError(null);
      onToast?.(`Loaded ${file.name}`, 'info');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to read file';
      setError(msg);
      onToast?.(msg, 'error');
    }
  };

  const handlePreview = async () => {
    setIsPreviewing(true);
    setError(null);
    setCommitCount(null);
    try {
      const res = await previewIngestAction(port, projectKey, rawContent, toolHint);
      setPreview(res);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Preview failed';
      setError(msg);
      onToast?.(msg, 'error');
    } finally {
      setIsPreviewing(false);
    }
  };

  const handleCommit = async () => {
    setIsCommitting(true);
    setError(null);
    try {
      const res = await commitIngestAction(port, projectKey, rawContent, toolHint);
      setPreview(res);
      setCommitCount(res.storedCount);
      onToast?.(`Ingested ${res.storedCount} decisions into ${projectKey}`, 'success');
      onIngested?.();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Commit failed';
      setError(msg);
      onToast?.(msg, 'error');
    } finally {
      setIsCommitting(false);
    }
  };

  const handleImportAdr = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsImportingAdr(true);
    setError(null);
    try {
      const decision = await importConfluenceAdrAction(port, projectKey, pageId);
      setImportedAdr(decision);
      setPageId('');
      onToast?.(`Imported Confluence ADR: ${decision.summary}`, 'success');
      onIngested?.();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Confluence ADR import failed';
      setError(msg);
      onToast?.(msg, 'error');
    } finally {
      setIsImportingAdr(false);
    }
  };

  const handleIndexJira = async (dryRun: boolean) => {
    setIsIndexingJira(true);
    setError(null);
    setJiraReport(null);
    try {
      const report = await port.indexJiraIssues({
        projectKey,
        issueKey: jiraIssueKey.trim() || undefined,
        jql: jiraJql.trim() || undefined,
        dryRun,
      });
      setJiraReport(report);
      if (!dryRun) {
        onToast?.(`Indexed ${report.storedCount} decisions from ${report.scannedCount} Jira issues`, 'success');
        onIngested?.();
      } else {
        onToast?.(`Found ${report.scannedCount} matching Jira issues`, 'info');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Jira indexing failed';
      setError(msg);
      onToast?.(msg, 'error');
    } finally {
      setIsIndexingJira(false);
    }
  };

  const handleExportBundle = async () => {
    setIsExporting(true);
    setError(null);
    try {
      const bundle = await port.exportBundle(projectKey);
      const formatted = JSON.stringify(bundle, null, 2);
      setExportedPreview(formatted);
      if (typeof document !== 'undefined' && typeof URL !== 'undefined') {
        const blob = new Blob([formatted], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `knox-${projectKey.toLowerCase()}-bundle.json`;
        a.click();
        URL.revokeObjectURL(url);
      }
      onToast?.(`Exported ${projectKey} JSON bundle`, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Export failed';
      setError(msg);
      onToast?.(msg, 'error');
    } finally {
      setIsExporting(false);
    }
  };

  const handleImportBundle = async () => {
    setIsImportingBundle(true);
    setError(null);
    setBundleImportedCount(null);
    try {
      const res = await importBundleAction(port, projectKey, bundleJson);
      setBundleImportedCount(res.importedDecisions);
      onToast?.(`Imported ${res.importedDecisions} decisions from bundle`, 'success');
      onIngested?.();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Bundle import failed';
      setError(msg);
      onToast?.(msg, 'error');
    } finally {
      setIsImportingBundle(false);
    }
  };

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-5 p-6">
      <header className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--border)] bg-[var(--card)] p-5">
        <div>
          <div className="text-overline">Knowledge Ingestion</div>
          <h1 className="mt-1 flex items-center gap-2 text-lg font-semibold text-[var(--foreground)]">
            <FileInput className="size-4 text-[var(--primary)]" aria-hidden />
            <span>Ingest Transcripts, Confluence ADRs &amp; Bundles</span>
          </h1>
          <p className="mt-1 text-xs text-[var(--muted-foreground)]">
            Parse AI coding transcripts, git logs, Confluence ADR pages, or portable JSON bundles into{' '}
            <span className="font-mono text-[var(--foreground)]">{projectKey}</span>.
          </p>
        </div>

        <div className="flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--background)] p-1">
          {(
            [
              { id: 'transcript', label: 'Transcript / Git Log' },
              { id: 'jira', label: 'Jira Issues / JQL' },
              { id: 'confluence', label: 'Confluence ADRs' },
              { id: 'bundle', label: 'JSON Bundle' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setActiveTab(tab.id);
                setError(null);
              }}
              aria-pressed={activeTab === tab.id}
              className={`cursor-pointer rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                activeTab === tab.id
                  ? 'bg-[var(--primary-muted)] text-[#79b8ff]'
                  : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </header>

      {error && (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-lg border border-[#e5566f]/40 bg-[rgba(229,86,111,0.12)] px-4 py-3 text-xs text-[#f47067]"
        >
          <AlertTriangle className="size-4 shrink-0" aria-hidden />
          <span>{error}</span>
        </div>
      )}

      {/* Transcript / JSON / Git Log Mode */}
      <section
        aria-label="Transcript and Git Log Ingest"
        className={activeTab === 'transcript' ? 'space-y-4' : 'hidden'}
      >
        <div className="rounded-lg border border-[var(--border)] bg-[var(--card)] p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium text-[var(--muted-foreground)]">Source Format:</span>
              {INGEST_TOOL_HINTS.map((hint) => (
                <button
                  key={hint}
                  type="button"
                  onClick={() => setToolHint(hint)}
                  aria-pressed={toolHint === hint}
                  className={`cursor-pointer rounded-full border px-2.5 py-0.5 font-mono text-[11px] transition-colors ${
                    toolHint === hint
                      ? 'border-[#4a8ad6]/50 bg-[var(--primary-muted)] text-[#79b8ff]'
                      : 'border-[var(--border)] bg-[var(--background)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
                  }`}
                >
                  {hint}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => {
                setRawContent(SAMPLE_TRANSCRIPT);
                setPreview(null);
                setCommitCount(null);
              }}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--background)] px-2.5 py-1 text-[11px] text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
            >
              <Sparkles className="size-3" aria-hidden />
              <span>Load Sample</span>
            </button>
          </div>

          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              const file = e.dataTransfer.files?.[0];
              if (file) void handleFileRead(file);
            }}
            className={`rounded-lg border-2 border-dashed p-4 text-center transition-colors ${
              isDragging
                ? 'border-[var(--primary)] bg-[var(--primary-muted)]'
                : 'border-[var(--border)] bg-[var(--background)]'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,.jsonl,.txt,.md,.log"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleFileRead(file);
              }}
            />
            <div className="flex flex-col items-center gap-1.5">
              <UploadCloud className="size-5 text-[var(--primary)]" aria-hidden />
              <p className="text-xs text-[var(--foreground)]">
                Drop a transcript (<span className="font-mono">.jsonl / .json / .md</span>) or git log here, or{' '}
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="cursor-pointer font-medium text-[var(--primary)] underline"
                >
                  browse files
                </button>
              </p>
            </div>
          </div>

          <textarea
            aria-label="Transcript, JSON, or git log content"
            value={rawContent}
            onChange={(e) => {
              setRawContent(e.target.value);
              setCommitCount(null);
            }}
            rows={8}
            placeholder="Paste Antigravity/Claude/Cursor transcript, JSONL, or `git log` output…"
            className="w-full rounded-md border border-[var(--border)] bg-[var(--background)] p-3 font-mono text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:border-[var(--primary)] focus:outline-none"
          />

          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => void handlePreview()}
              disabled={isPreviewing || isCommitting}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--background)] px-3.5 py-2 text-xs font-medium text-[var(--foreground)] hover:border-[var(--muted-foreground)] disabled:opacity-50"
            >
              <FileCode2 className="size-3.5" aria-hidden />
              <span>{isPreviewing ? 'Previewing…' : 'Dry-Run Preview'}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleCommit()}
              disabled={isCommitting || isPreviewing || !canMutate}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-[var(--primary)] px-3.5 py-2 text-xs font-medium text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <CheckCircle2 className="size-3.5" aria-hidden />
              <span>{isCommitting ? 'Committing…' : 'Commit Ingest'}</span>
            </button>
          </div>
        </div>

        {commitCount !== null && (
          <div
            role="status"
            aria-live="polite"
            className="flex items-center gap-2 rounded-lg border border-[#44a282]/40 bg-[rgba(68,162,130,0.12)] px-4 py-3 text-xs text-[#56d364]"
          >
            <CheckCircle2 className="size-4 shrink-0" aria-hidden />
            <span>Committed {commitCount} new decisions into {projectKey}.</span>
          </div>
        )}

        {preview && (
          <div
            role="status"
            aria-live="polite"
            className="rounded-lg border border-[var(--border)] bg-[var(--card)] p-5 space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-overline">Dry-Run Staging Preview</div>
                <div className="mt-1 text-xs text-[var(--foreground)]">
                  Detected format: <span className="font-mono text-[var(--primary)]">{preview.detectedFormat}</span> ·{' '}
                  <span className="font-mono">{preview.totalParsed}</span> parsed ·{' '}
                  <span className="font-mono">{preview.duplicateCount}</span> duplicates skipped
                </div>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {(['decide', 'doubt', 'guardrail', 'note'] as const).map((kind) => (
                  <span
                    key={kind}
                    className={`rounded-full border px-2 py-0.5 font-mono text-[10px] uppercase ${KIND_BADGE_STYLES[kind]}`}
                  >
                    {kind}: {preview.countsByKind[kind] ?? 0}
                  </span>
                ))}
              </div>
            </div>

            {preview.filesTouched.length > 0 && (
              <div className="text-[11px] text-[var(--muted-foreground)]">
                Files touched:{' '}
                <span className="font-mono text-[var(--foreground)]">
                  {preview.filesTouched.slice(0, 8).join(', ')}
                </span>
              </div>
            )}

            <ul className="space-y-2">
              {preview.entries.map((entry, idx) => (
                <li
                  key={`${entry.ruleId}-${idx}`}
                  className="rounded-md border border-[var(--border)] bg-[var(--background)] p-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className={`rounded border px-1.5 py-0.5 font-mono text-[10px] uppercase ${KIND_BADGE_STYLES[entry.kind]}`}
                      >
                        {entry.kind}
                      </span>
                      <span className="truncate text-xs font-medium text-[var(--foreground)]">
                        {entry.summary}
                      </span>
                    </div>
                    <span className="shrink-0 font-mono text-[10px] text-[var(--muted-foreground)]">
                      {entry.actor} · {Math.round(entry.confidence * 100)}%
                    </span>
                  </div>
                  {entry.files.length > 0 && (
                    <div className="mt-1 font-mono text-[11px] text-[var(--muted-foreground)]">
                      {entry.files.join(', ')}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      {/* Jira Issues / JQL Indexer */}
      <section
        aria-label="Jira Issues Indexer"
        className={activeTab === 'jira' ? 'space-y-4' : 'hidden'}
      >
        <div className="rounded-lg border border-[var(--border)] bg-[var(--card)] p-5 space-y-4">
          <div className="flex items-center gap-2 text-xs font-semibold text-[var(--foreground)]">
            <FileInput className="size-4 text-[var(--primary)]" aria-hidden />
            <span>Index Verified Jira Issues &amp; Comments</span>
          </div>
          <p className="text-xs text-[var(--muted-foreground)]">
            Extract decisions, open doubts, and GitHub PR/commit links directly from Jira issues in{' '}
            <span className="font-mono text-[var(--foreground)]">{projectKey}</span> (Zero-Egress).
          </p>
          <div className="grid gap-2 sm:grid-cols-2">
            <input
              type="text"
              aria-label="Jira Issue Key"
              value={jiraIssueKey}
              onChange={(e) => setJiraIssueKey(e.target.value)}
              placeholder="Issue Key (e.g. KNOX-12)"
              className="h-9 rounded-md border border-[var(--border)] bg-[var(--background)] px-3 font-mono text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:border-[var(--primary)] focus:outline-none"
            />
            <input
              type="text"
              aria-label="JQL Query"
              value={jiraJql}
              onChange={(e) => setJiraJql(e.target.value)}
              placeholder={`Optional JQL (default: project = ${projectKey || 'KNOX'})`}
              className="h-9 rounded-md border border-[var(--border)] bg-[var(--background)] px-3 font-mono text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:border-[var(--primary)] focus:outline-none"
            />
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => void handleIndexJira(true)}
              disabled={isIndexingJira}
              className="cursor-pointer rounded-md border border-[var(--border)] bg-[var(--background)] px-3 py-1.5 text-xs font-medium text-[var(--foreground)] hover:border-[var(--primary)] disabled:opacity-50"
            >
              Dry-Run Preview
            </button>
            <button
              type="button"
              onClick={() => void handleIndexJira(false)}
              disabled={isIndexingJira || !canMutate}
              className="cursor-pointer rounded-md bg-[var(--primary)] px-4 py-1.5 text-xs font-medium text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isIndexingJira ? 'Indexing…' : 'Index Jira Issues'}
            </button>
          </div>
        </div>

        {jiraReport && (
          <div
            role="status"
            aria-live="polite"
            className="rounded-lg border border-[var(--border)] bg-[var(--card)] p-4 space-y-2"
          >
            <div className="text-xs font-semibold text-[var(--foreground)]">
              Scanned {jiraReport.scannedCount} Jira issue(s) · Stored {jiraReport.storedCount}
              {jiraReport.dryRun ? ' (dry-run)' : ''}
            </div>
            <ul className="space-y-1 font-mono text-[11px] text-[var(--muted-foreground)]">
              {jiraReport.summaries.slice(0, 8).map((s, idx) => (
                <li key={idx}>• {s}</li>
              ))}
            </ul>
          </div>
        )}
      </section>

      {/* Confluence ADR Mode */}
      <section
        aria-label="Confluence ADR Import"
        className={activeTab === 'confluence' ? 'space-y-4' : 'hidden'}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (spaceKey.trim() && !pageId.trim()) {
              setIsImportingAdr(true);
              setError(null);
              void port
                .indexConfluenceSource({ projectKey, spaceKey: spaceKey.trim(), dryRun: false })
                .then((report) => {
                  setConfluenceReport(report);
                  onToast?.(
                    `Indexed ${report.storedCount} Confluence pages from space ${spaceKey.trim()}`,
                    'success',
                  );
                  onIngested?.();
                })
                .catch((err) => {
                  const msg = err instanceof Error ? err.message : 'Confluence space index failed';
                  setError(msg);
                  onToast?.(msg, 'error');
                })
                .finally(() => setIsImportingAdr(false));
            } else {
              void handleImportAdr(e);
            }
          }}
          className="rounded-lg border border-[var(--border)] bg-[var(--card)] p-5 space-y-4"
        >
          <div className="flex items-center gap-2 text-xs font-semibold text-[var(--foreground)]">
            <BookOpen className="size-4 text-[var(--primary)]" aria-hidden />
            <span>Import Confluence Architecture Decision Records (Page or Space)</span>
          </div>
          <p className="text-xs text-[var(--muted-foreground)]">
            Fetch a Confluence page (ID or URL) or batch-index an entire Confluence space via Forge Confluence API.
          </p>
          <div className="grid gap-2 sm:grid-cols-2">
            <input
              type="text"
              aria-label="Confluence Page ID"
              value={pageId}
              onChange={(e) => setPageId(e.target.value)}
              placeholder="Confluence Page ID or URL (e.g. 123456)"
              className="h-9 rounded-md border border-[var(--border)] bg-[var(--background)] px-3 font-mono text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:border-[var(--primary)] focus:outline-none"
            />
            <input
              type="text"
              aria-label="Confluence Space Key"
              value={spaceKey}
              onChange={(e) => setSpaceKey(e.target.value)}
              placeholder="Or Space Key (e.g. ENG) to batch-index"
              className="h-9 rounded-md border border-[var(--border)] bg-[var(--background)] px-3 font-mono text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:border-[var(--primary)] focus:outline-none"
            />
          </div>
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={isImportingAdr || !canMutate}
              className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-md bg-[var(--primary)] px-4 text-xs font-medium text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <BookOpen className="size-3.5" aria-hidden />
              <span>{isImportingAdr ? 'Importing…' : 'Import Confluence ADR'}</span>
            </button>
          </div>
        </form>

        {confluenceReport && (
          <div
            role="status"
            aria-live="polite"
            className="rounded-lg border border-[var(--border)] bg-[var(--card)] p-4 space-y-2"
          >
            <div className="text-xs font-semibold text-[#56d364]">
              Scanned {confluenceReport.scannedCount} Confluence page(s) · Stored {confluenceReport.storedCount}
            </div>
            <ul className="space-y-1 font-mono text-[11px] text-[var(--muted-foreground)]">
              {confluenceReport.summaries.slice(0, 8).map((s, idx) => (
                <li key={idx}>• {s}</li>
              ))}
            </ul>
          </div>
        )}

        {importedAdr && (
          <div className="flex items-center justify-between gap-3 rounded-lg border border-[#44a282]/40 bg-[rgba(68,162,130,0.12)] p-4">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-[#56d364]">
                Imported ADR: {importedAdr.summary}
              </div>
              <div className="mt-0.5 font-mono text-[11px] text-[var(--muted-foreground)]">
                Page {importedAdr.confluencePageId} · Node {importedAdr.id}
              </div>
            </div>
            {onSelectDecision && (
              <button
                type="button"
                onClick={() => onSelectDecision(importedAdr.id)}
                className="shrink-0 cursor-pointer rounded-md border border-[var(--border)] bg-[var(--card)] px-3 py-1.5 text-xs font-medium text-[var(--foreground)] hover:border-[var(--primary)]"
              >
                Inspect Node
              </button>
            )}
          </div>
        )}
      </section>

      {/* JSON Bundle Export / Import Mode */}
      <section
        aria-label="JSON Bundle Export and Import"
        className={activeTab === 'bundle' ? 'grid gap-4 md:grid-cols-2' : 'hidden'}
      >
        <div className="rounded-lg border border-[var(--border)] bg-[var(--card)] p-5 space-y-4">
          <div className="flex items-center gap-2 text-xs font-semibold text-[var(--foreground)]">
            <Download className="size-4 text-[var(--primary)]" aria-hidden />
            <span>Export Project Bundle</span>
          </div>
          <p className="text-xs text-[var(--muted-foreground)]">
            Download all decisions, relations, and roster metadata for {projectKey} as a portable JSON bundle.
          </p>
          <button
            type="button"
            onClick={() => void handleExportBundle()}
            disabled={isExporting}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--background)] px-3.5 py-2 text-xs font-medium text-[var(--foreground)] hover:border-[var(--primary)] disabled:opacity-50"
          >
            <Package className="size-3.5" aria-hidden />
            <span>{isExporting ? 'Exporting…' : 'Export JSON Bundle'}</span>
          </button>
          {exportedPreview && (
            <pre className="max-h-56 overflow-auto rounded-md border border-[var(--border)] bg-[var(--background)] p-3 font-mono text-[11px] text-[var(--muted-foreground)]">
              {exportedPreview}
            </pre>
          )}
        </div>

        <div className="rounded-lg border border-[var(--border)] bg-[var(--card)] p-5 space-y-4">
          <div className="flex items-center gap-2 text-xs font-semibold text-[var(--foreground)]">
            <UploadCloud className="size-4 text-[var(--primary)]" aria-hidden />
            <span>Import Project Bundle</span>
          </div>
          <p className="text-xs text-[var(--muted-foreground)]">
            Paste an exported Knox JSON bundle to merge decisions into {projectKey}.
          </p>
          <textarea
            aria-label="Bundle JSON input"
            value={bundleJson}
            onChange={(e) => setBundleJson(e.target.value)}
            rows={6}
            placeholder='{"version":1,"projectKey":"DEMO","decisions":[...]}'
            className="w-full rounded-md border border-[var(--border)] bg-[var(--background)] p-3 font-mono text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:border-[var(--primary)] focus:outline-none"
          />
          <div className="flex items-center justify-between gap-2">
            {bundleImportedCount !== null ? (
              <span className="text-xs text-[#56d364]">
                Imported {bundleImportedCount} decisions.
              </span>
            ) : (
              <span />
            )}
            <button
              type="button"
              onClick={() => void handleImportBundle()}
              disabled={isImportingBundle || !canMutate}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-[var(--primary)] px-3.5 py-2 text-xs font-medium text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <UploadCloud className="size-3.5" aria-hidden />
              <span>{isImportingBundle ? 'Importing…' : 'Import Bundle'}</span>
            </button>
          </div>
        </div>
      </section>
    </div>
  );
};
