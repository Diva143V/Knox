import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  GitBranch,
  PlugZap,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import type { KnoxUiPort, WebhookInfoPayload } from '../../services/port';
import { useOptionalKnoxWorkspace } from '../../context/KnoxWorkspace';
import {
  buildMcpClientSnippet,
  filterMcpTools,
  FORGE_MCP_URL,
  KNOX_MCP_TOOLS as KNOX_MCP_TOOL_NAMES,
  MCP_CLIENT_SNIPPETS,
  type McpCategoryFilter,
  type McpClientId,
  type McpToolCategory,
} from '../../lib/mcpCatalog';
import type { ToastVariant } from '../layout/shellState';

const KNOX_MCP_TOOL_COUNT = KNOX_MCP_TOOL_NAMES.length;

const CATEGORY_BADGE: Record<McpToolCategory, string> = {
  read: 'border-[#4a8ad6]/40 bg-[rgba(74,138,214,0.14)] text-[#79b8ff]',
  write: 'border-[#44a282]/40 bg-[rgba(68,162,130,0.14)] text-[#56d364]',
  guardrail: 'border-[#e5566f]/40 bg-[rgba(229,86,111,0.14)] text-[#f47067]',
  jira: 'border-[#d9a441]/40 bg-[rgba(217,164,65,0.14)] text-[#e3b341]',
};

export function buildGitHubWorkflowYaml(projectKey: string): string {
  const key = projectKey || 'KNOX';
  return `name: Knox PR Guardrail Check
on:
  pull_request:
    types: [opened, synchronize]
jobs:
  knox-guardrail:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 2
      - name: Check PR diff via Knox rovo:mcp
        env:
          KNOX_WEBHOOK_URL: \${{ secrets.KNOX_WEBHOOK_URL }}
        run: |
          echo "Checking PR #\${{ github.event.pull_request.number }} for ${key}"
          git diff --name-only HEAD~1 HEAD`;
}

export interface McpViewProps {
  projectKey?: string;
  port?: KnoxUiPort;
  onToast?: (message: string, variant?: ToastVariant) => void;
}

export const McpView: React.FC<McpViewProps> = ({
  projectKey: projectKeyProp,
  port: portProp,
  onToast: onToastProp,
}) => {
  const workspace = useOptionalKnoxWorkspace();
  const projectKey = projectKeyProp ?? workspace?.projectKey ?? '';
  const port = portProp ?? workspace?.port;
  const onToast = onToastProp ?? workspace?.showToast;
  const [categoryFilter, setCategoryFilter] = useState<McpCategoryFilter>('all');
  const [expandedTool, setExpandedTool] = useState<string | null>('knox-record-decision');
  const [activeClient, setActiveClient] = useState<McpClientId>('antigravity');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const inWorkspace = workspace !== null;
  const [localWebhookInfo, setLocalWebhookInfo] = useState<WebhookInfoPayload | null>(null);
  const webhookInfo = workspace?.webhookInfo ?? localWebhookInfo;

  useEffect(() => {
    if (inWorkspace || !port) return;
    let cancelled = false;
    void port
      .getWebhookInfo()
      .then((info) => {
        if (!cancelled) setLocalWebhookInfo(info);
      })
      .catch(() => {
        // Best-effort outside KnoxWorkspaceProvider; provider owns loading when present.
      });
    return () => {
      cancelled = true;
    };
  }, [inWorkspace, port]);

  const githubWorkflowYaml = useMemo(
    () => buildGitHubWorkflowYaml(projectKey),
    [projectKey],
  );

  const filteredTools = useMemo(() => filterMcpTools(categoryFilter), [categoryFilter]);
  const activeClientDef =
    MCP_CLIENT_SNIPPETS.find((c) => c.id === activeClient) ?? MCP_CLIENT_SNIPPETS[0]!;
  const clientSnippet = useMemo(
    () => buildMcpClientSnippet(activeClient),
    [activeClient],
  );

  const copyText = async (key: string, value: string, label: string) => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard) {
        await navigator.clipboard.writeText(value);
      }
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 2000);
      onToast?.(`Copied ${label} to clipboard`, 'success');
    } catch {
      onToast?.('Clipboard copy unavailable in this browser context', 'warning');
    }
  };

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-5 p-6">
      <header className="rounded-lg border border-[var(--border)] bg-[var(--card)] p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="text-overline">Atlassian Cloud rovo:mcp</div>
            <h1 className="mt-1 flex items-center gap-2 text-lg font-semibold text-[var(--foreground)]">
              <PlugZap className="size-4 text-[var(--primary)]" aria-hidden />
              <span>Knox Rovo MCP Server &amp; Tool Inspector</span>
            </h1>
            <p className="mt-1 text-xs text-[var(--muted-foreground)]">
              Expose all {KNOX_MCP_TOOL_COUNT} Knox decision, guardrail, roster, and Jira tools to Rovo Chat and external AI IDEs via{' '}
              <span className="font-mono text-[var(--foreground)]">rovo:mcp (knox-rovo-mcp)</span> at{' '}
              <span className="font-mono text-[var(--foreground)]">{FORGE_MCP_URL}</span>.
            </p>
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[#44a282]/40 bg-[rgba(68,162,130,0.14)] px-3 py-1 font-mono text-[11px] text-[#56d364]">
            <ShieldCheck className="size-3.5" aria-hidden />
            <span>
              Forge Hosted · {KNOX_MCP_TOOL_COUNT} Tools
            </span>
          </span>
        </div>
      </header>

      {/* Client Setup Snippets */}
      <section className="rounded-lg border border-[var(--border)] bg-[var(--card)] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs font-semibold text-[var(--foreground)]">
            <Terminal className="size-4 text-[var(--primary)]" aria-hidden />
            <span>Connect AI Coding Clients</span>
          </div>
          <div className="flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--background)] p-1">
            {MCP_CLIENT_SNIPPETS.map((client) => (
              <button
                key={client.id}
                type="button"
                onClick={() => setActiveClient(client.id)}
                aria-pressed={activeClient === client.id}
                className={`cursor-pointer rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                  activeClient === client.id
                    ? 'bg-[var(--primary-muted)] text-[#79b8ff]'
                    : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
                }`}
              >
                {client.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--muted-foreground)]">
          <span>
            Config file: <code className="font-mono text-[var(--foreground)]">{activeClientDef.configPath}</code> —{' '}
            {activeClientDef.notes}
          </span>
          <button
            type="button"
            onClick={() => void copyText(`client-${activeClient}`, clientSnippet, `${activeClientDef.label} config`)}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--background)] px-2.5 py-1 text-[11px] font-medium text-[var(--foreground)] hover:border-[var(--primary)]"
          >
            {copiedKey === `client-${activeClient}` ? (
              <Check className="size-3 text-[#56d364]" aria-hidden />
            ) : (
              <Copy className="size-3" aria-hidden />
            )}
            <span>{copiedKey === `client-${activeClient}` ? 'Copied' : 'Copy Snippet'}</span>
          </button>
        </div>

        <pre className="overflow-x-auto rounded-md border border-[var(--border)] bg-[var(--background)] p-3.5 font-mono text-[11px] leading-relaxed text-[var(--foreground)]">
          {clientSnippet}
        </pre>
      </section>

      {/* Real-Time GitHub Webhook & CI Integration */}
      <section className="rounded-lg border border-[var(--border)] bg-[var(--card)] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs font-semibold text-[var(--foreground)]">
            <GitBranch className="size-4 text-[var(--primary)]" aria-hidden />
            <span>GitHub Real-Time Webhook &amp; CI Workflow</span>
          </div>
          <span className="rounded-full border border-[#44a282]/40 bg-[rgba(68,162,130,0.14)] px-2.5 py-0.5 font-mono text-[10px] text-[#56d364]">
            Zero-Egress · Runs on Atlassian
          </span>
        </div>

        <p className="text-xs text-[var(--muted-foreground)]">
          Paste the Forge <span className="font-mono text-[var(--foreground)]">knox-git-webhook</span> URL into{' '}
          <span className="font-medium text-[var(--foreground)]">GitHub Repo → Settings → Webhooks</span>{' '}
          (events: <span className="font-mono">push</span>, <span className="font-mono">pull_request</span>) to
          monitor commits and PRs automatically without outbound API egress.
        </p>

        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[var(--border)] bg-[var(--background)] px-3 py-2">
          <code className="truncate font-mono text-[11px] text-[var(--foreground)]">
            {webhookInfo?.url ?? 'Deploy Forge app to generate knox-git-webhook URL'}
          </code>
          {webhookInfo?.url && (
            <button
              type="button"
              onClick={() => void copyText('webhook-url', webhookInfo.url!, 'GitHub webhook URL')}
              className="inline-flex cursor-pointer items-center gap-1 rounded border border-[var(--border)] bg-[var(--card)] px-2 py-1 text-[11px] text-[var(--foreground)] hover:border-[var(--primary)]"
            >
              {copiedKey === 'webhook-url' ? (
                <Check className="size-3 text-[#56d364]" aria-hidden />
              ) : (
                <Copy className="size-3" aria-hidden />
              )}
              <span>{copiedKey === 'webhook-url' ? 'Copied' : 'Copy URL'}</span>
            </button>
          )}
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs text-[var(--muted-foreground)]">
            <span>
              CI Snippet (<span className="font-mono text-[var(--foreground)]">.github/workflows/knox-guardrail.yml</span>)
            </span>
            <button
              type="button"
              onClick={() => void copyText('gh-ci', githubWorkflowYaml, 'GitHub Actions workflow')}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--background)] px-2.5 py-1 text-[11px] font-medium text-[var(--foreground)] hover:border-[var(--primary)]"
            >
              {copiedKey === 'gh-ci' ? (
                <Check className="size-3 text-[#56d364]" aria-hidden />
              ) : (
                <Copy className="size-3" aria-hidden />
              )}
              <span>{copiedKey === 'gh-ci' ? 'Copied' : 'Copy YAML'}</span>
            </button>
          </div>
          <pre className="overflow-x-auto rounded-md border border-[var(--border)] bg-[var(--background)] p-3.5 font-mono text-[11px] leading-relaxed text-[var(--foreground)]">
            {githubWorkflowYaml}
          </pre>
        </div>
      </section>

      {/* Registered MCP Tools Inspector */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">
            Registered MCP Tools ({filteredTools.length})
          </h2>
          <div className="flex flex-wrap gap-1" role="toolbar" aria-label="Filter MCP tools">
            {(['all', 'read', 'write', 'guardrail', 'jira'] as const).map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setCategoryFilter(cat)}
                aria-pressed={categoryFilter === cat}
                className={`cursor-pointer rounded-md border px-2.5 py-1 font-mono text-[11px] uppercase transition-colors ${
                  categoryFilter === cat
                    ? 'border-[#4a8ad6]/50 bg-[var(--primary-muted)] text-[#79b8ff]'
                    : 'border-[var(--border)] bg-[var(--card)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
                }`}
              >
                {cat}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-2" role="list">
          {filteredTools.map((tool) => {
            const isExpanded = expandedTool === tool.name;
            return (
              <div
                key={tool.name}
                role="listitem"
                className="overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--card)]"
              >
                <button
                  type="button"
                  onClick={() => setExpandedTool(isExpanded ? null : tool.name)}
                  aria-expanded={isExpanded}
                  className="flex w-full cursor-pointer items-center justify-between gap-3 p-3.5 text-left transition-colors hover:bg-[var(--background)]/40"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    {isExpanded ? (
                      <ChevronDown className="size-4 shrink-0 text-[var(--primary)]" aria-hidden />
                    ) : (
                      <ChevronRight className="size-4 shrink-0 text-[var(--muted-foreground)]" aria-hidden />
                    )}
                    <span className="font-mono text-xs font-semibold text-[var(--foreground)]">
                      {tool.name}
                    </span>
                    <span className="hidden truncate text-xs text-[var(--muted-foreground)] sm:inline">
                      — {tool.description}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <span className="font-mono text-[10px] text-[var(--muted-foreground)]">
                      {tool.actionVerb}
                    </span>
                    <span
                      className={`rounded border px-2 py-0.5 font-mono text-[10px] uppercase ${CATEGORY_BADGE[tool.category]}`}
                    >
                      {tool.category}
                    </span>
                  </div>
                </button>

                {isExpanded && (
                  <div className="space-y-3 border-t border-[var(--border)] bg-[var(--background)]/50 p-4 text-xs">
                    <p className="text-[var(--foreground)]">{tool.description}</p>
                    <div className="space-y-1.5">
                      <div className="text-overline">Inputs</div>
                      <div className="grid gap-1.5 sm:grid-cols-2">
                        {tool.params.map((param) => (
                          <div
                            key={param.name}
                            className="rounded border border-[var(--border)] bg-[var(--card)] px-2.5 py-1.5"
                          >
                            <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                              <span className="text-[var(--foreground)]">
                                {param.name}
                                {param.required && <span className="text-[#f47067]"> *</span>}
                              </span>
                              <span className="text-[var(--muted-foreground)]">{param.type}</span>
                            </div>
                            <div className="mt-0.5 text-[11px] text-[var(--muted-foreground)]">
                              {param.description}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="text-overline">Example Payload</span>
                        <button
                          type="button"
                          onClick={() =>
                            void copyText(
                              `tool-${tool.name}`,
                              JSON.stringify(tool.examplePayload, null, 2),
                              `${tool.name} payload`,
                            )
                          }
                          className="inline-flex cursor-pointer items-center gap-1 rounded border border-[var(--border)] bg-[var(--card)] px-2 py-0.5 text-[11px] text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                        >
                          <Copy className="size-3" aria-hidden />
                          <span>Copy JSON</span>
                        </button>
                      </div>
                      <pre className="overflow-x-auto rounded border border-[var(--border)] bg-[var(--background)] p-2.5 font-mono text-[11px] text-[var(--foreground)]">
                        {JSON.stringify(tool.examplePayload, null, 2)}
                      </pre>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
};
