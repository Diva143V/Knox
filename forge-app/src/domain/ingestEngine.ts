import type { DecisionEngine } from './decisionEngine';
import type {
  DecisionKind,
  KnoxDecision,
  RecordDecisionInput,
  StoragePort,
} from './types';

export type IngestToolName =
  | 'auto'
  | 'antigravity'
  | 'claude'
  | 'cursor'
  | 'chatgpt'
  | 'git'
  | 'generic';

export interface ParsedIngestEntry {
  kind: DecisionKind;
  actor: string;
  summary: string;
  rationale: string | null;
  rejectedAlternatives: string[];
  files: string[];
  tags: string[];
  commitSha: string | null;
  confidence: number;
  ruleId: string;
}

export interface IngestPreviewReport {
  detectedFormat: Exclude<IngestToolName, 'auto'>;
  totalParsed: number;
  countsByKind: Record<DecisionKind, number>;
  duplicateCount: number;
  filesTouched: string[];
  entries: ParsedIngestEntry[];
}

export interface IngestCommitReport extends IngestPreviewReport {
  storedCount: number;
  createdIds: string[];
}

/**
 * Deterministic, zero-LLM transcript and log ingestion engine supporting
 * Antigravity JSONL, Claude Code/Desktop, Cursor Composer, ChatGPT exports,
 * Git logs, and generic Markdown/JSON/text.
 */
export class IngestEngine {
  constructor(
    private readonly storage: StoragePort,
    private readonly decisions: DecisionEngine,
  ) {}

  detectFormat(raw: string): Exclude<IngestToolName, 'auto'> {
    const trimmed = raw.trim();
    if (!trimmed) return 'generic';

    if (/^commit [0-9a-f]{7,40}\b/m.test(trimmed) || /^COMMIT_START/m.test(trimmed)) {
      return 'git';
    }
    if (trimmed.includes('"step_index"') && trimmed.includes('"type"')) {
      return 'antigravity';
    }
    if (trimmed.includes('"composerData"') || trimmed.includes('"bubbleId"') || trimmed.includes('"codeBlocks"')) {
      return 'cursor';
    }
    if (trimmed.includes('"tool_use"') || trimmed.includes('"chat_messages"') || trimmed.includes('"sender":"human"')) {
      return 'claude';
    }
    if (trimmed.includes('"mapping"') && trimmed.includes('"author"')) {
      return 'chatgpt';
    }
    return 'generic';
  }

  parseTranscript(
    raw: string,
    toolHint: IngestToolName = 'auto',
    actorOverride?: string,
  ): { format: Exclude<IngestToolName, 'auto'>; entries: ParsedIngestEntry[] } {
    const format = toolHint === 'auto' ? this.detectFormat(raw) : toolHint;
    let rawTexts: Array<{ text: string; actor: string; files?: string[]; commitSha?: string }> = [];

    if (format === 'git') {
      rawTexts = parseGitLog(raw);
    } else if (format === 'antigravity' || format === 'claude') {
      rawTexts = parseJsonLinesOrChat(raw, format);
    } else if (format === 'cursor') {
      rawTexts = parseCursorJson(raw);
    } else if (format === 'chatgpt') {
      rawTexts = parseChatGptJson(raw);
    } else {
      rawTexts = parseGenericText(raw);
    }

    const entries: ParsedIngestEntry[] = [];
    for (const item of rawTexts) {
      const classified = classifyByRules(
        item.text,
        actorOverride?.trim() || item.actor || format,
        item.files,
        item.commitSha,
      );
      if (classified) {
        entries.push(classified);
      }
    }

    return { format, entries };
  }

  async previewIngest(
    projectKey: string,
    raw: string,
    toolHint: IngestToolName = 'auto',
    actorOverride?: string,
  ): Promise<IngestPreviewReport> {
    await this.storage.ensureReady();
    const { format, entries } = this.parseTranscript(raw, toolHint, actorOverride);
    const existing = await this.storage.listDecisions({ projectKey, currentOnly: true });
    const existingSummaries = new Set(existing.map((d) => d.summary.toLowerCase()));

    const countsByKind: Record<DecisionKind, number> = {
      decide: 0,
      doubt: 0,
      guardrail: 0,
      note: 0,
    };
    const touched = new Set<string>();
    let duplicateCount = 0;

    for (const entry of entries) {
      countsByKind[entry.kind] += 1;
      for (const f of entry.files) touched.add(f);
      if (existingSummaries.has(entry.summary.toLowerCase())) {
        duplicateCount += 1;
      }
    }

    return {
      detectedFormat: format,
      totalParsed: entries.length,
      countsByKind,
      duplicateCount,
      filesTouched: Array.from(touched),
      entries,
    };
  }

  async commitIngest(
    projectKey: string,
    raw: string,
    toolHint: IngestToolName = 'auto',
    actorOverride?: string,
  ): Promise<IngestCommitReport> {
    const preview = await this.previewIngest(projectKey, raw, toolHint, actorOverride);
    const createdIds: string[] = [];

    for (const entry of preview.entries) {
      const input: RecordDecisionInput = {
        projectKey,
        actor: entry.actor,
        kind: entry.kind,
        summary: entry.summary,
        rationale: entry.rationale,
        rejectedAlternatives: entry.rejectedAlternatives,
        files: entry.files,
        tags: [...entry.tags, preview.detectedFormat],
        commitSha: entry.commitSha,
        confidence: entry.confidence,
      };
      const saved: KnoxDecision = await this.decisions.recordDecision(input);
      if ((saved.seenCount ?? 1) === 1) {
        createdIds.push(saved.id);
      }
    }

    return {
      ...preview,
      storedCount: createdIds.length,
      createdIds,
    };
  }
}

function classifyByRules(
  text: string,
  actor: string,
  presetFiles?: string[],
  commitSha?: string,
): ParsedIngestEntry | null {
  const clean = text.trim();
  if (clean.length < 15) return null; // R07: exclude short chatter

  const files = Array.from(new Set([...(presetFiles ?? []), ...extractFilePaths(clean)]));
  const lower = clean.toLowerCase();

  // R06: unanswered question -> doubt
  if (clean.endsWith('?') || /\b(doubt|unsure|should we|todo|tbd|question)\b/i.test(lower)) {
    return {
      kind: 'doubt',
      actor,
      summary: clean.slice(0, 180),
      rationale: clean.length > 180 ? clean : null,
      rejectedAlternatives: [],
      files,
      tags: ['ingested'],
      commitSha: commitSha ?? null,
      confidence: 0.7,
      ruleId: 'R06',
    };
  }

  // Guardrail / prohibition
  if (/\b(never|must not|do not|forbid|guardrail|rejected)\b/i.test(lower)) {
    return {
      kind: 'guardrail',
      actor,
      summary: clean.slice(0, 180),
      rationale: clean.length > 180 ? clean : null,
      rejectedAlternatives: extractRejected(clean),
      files,
      tags: ['ingested', 'guardrail'],
      commitSha: commitSha ?? null,
      confidence: 0.85,
      ruleId: 'R05',
    };
  }

  // R05: explicit architectural decision
  if (/\b(decided|decision|chose|adopted|switched to|architecture|adr)\b/i.test(lower)) {
    return {
      kind: 'decide',
      actor,
      summary: clean.slice(0, 180),
      rationale: clean.length > 180 ? clean : null,
      rejectedAlternatives: extractRejected(clean),
      files,
      tags: ['ingested'],
      commitSha: commitSha ?? null,
      confidence: 0.8,
      ruleId: 'R05',
    };
  }

  // R01/R10/R04 fallback note
  const ruleId = /\b(error|failed|exception|stack)\b/i.test(lower)
    ? 'R10'
    : files.length > 0
      ? 'R01'
      : 'R04';

  return {
    kind: 'note',
    actor,
    summary: clean.slice(0, 180),
    rationale: clean.length > 180 ? clean : null,
    rejectedAlternatives: [],
    files,
    tags: ['ingested'],
    commitSha: commitSha ?? null,
    confidence: files.length > 0 ? 0.9 : 0.6,
    ruleId,
  };
}

function extractFilePaths(text: string): string[] {
  const matches = text.match(/(?:[a-zA-Z0-9_.-]+\/)+[a-zA-Z0-9_.-]+\.[a-zA-Z0-9]+/g) ?? [];
  return Array.from(new Set(matches.slice(0, 10)));
}

function extractRejected(text: string): string[] {
  const match = text.match(/(?:rejected|instead of|avoid)\s*:?\s*([^\n.;]+)/i);
  return match?.[1] ? [match[1].trim()] : [];
}

function parseGitLog(
  raw: string,
): Array<{ text: string; actor: string; files?: string[]; commitSha?: string }> {
  const blocks = raw.split(/^(?=commit [0-9a-f]{7,40}\b|COMMIT_START)/m).filter(Boolean);
  return blocks.map((block) => {
    const shaMatch = block.match(/commit ([0-9a-f]{7,40})/);
    const authorMatch = block.match(/Author:\s*([^\n<]+)/);
    const lines = block
      .split('\n')
      .filter((l) => !l.startsWith('commit ') && !l.startsWith('Author:') && !l.startsWith('Date:'))
      .map((l) => l.trim())
      .filter(Boolean);
    return {
      text: lines.join(' '),
      actor: authorMatch?.[1]?.trim() || 'git',
      commitSha: shaMatch?.[1],
    };
  });
}

function parseJsonLinesOrChat(
  raw: string,
  tool: 'antigravity' | 'claude',
): Array<{ text: string; actor: string }> {
  const results: Array<{ text: string; actor: string }> = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>;
      if (Array.isArray(obj.chat_messages)) {
        for (const msg of obj.chat_messages as Array<Record<string, unknown>>) {
          if (typeof msg.text === 'string') {
            results.push({ text: msg.text, actor: String(msg.sender ?? tool) });
          }
        }
        continue;
      }
      const text =
        typeof obj.text === 'string'
          ? obj.text
          : typeof obj.summary === 'string'
            ? obj.summary
            : typeof obj.content === 'string'
              ? obj.content
              : '';
      if (text) results.push({ text, actor: String(obj.actor ?? tool) });
    } catch {
      results.push({ text: trimmed, actor: tool });
    }
  }
  return results;
}

function parseCursorJson(raw: string): Array<{ text: string; actor: string }> {
  try {
    const parsed = JSON.parse(raw) as {
      messages?: Array<{ text?: string; role?: string }>;
      conversation?: Array<{ text?: string; type?: number }>;
    };
    const items = parsed.messages ?? parsed.conversation ?? [];
    return items
      .filter((m) => typeof m.text === 'string' && m.text.trim().length > 0)
      .map((m) => ({ text: m.text!, actor: 'cursor' }));
  } catch {
    return parseGenericText(raw, 'cursor');
  }
}

function parseChatGptJson(raw: string): Array<{ text: string; actor: string }> {
  try {
    const parsed = JSON.parse(raw) as Array<{
      mapping?: Record<string, { message?: { author?: { role?: string }; content?: { parts?: string[] } } }>;
    }>;
    const convs = Array.isArray(parsed) ? parsed : [parsed];
    const out: Array<{ text: string; actor: string }> = [];
    for (const conv of convs) {
      for (const node of Object.values(conv.mapping ?? {})) {
        const parts = node.message?.content?.parts;
        if (Array.isArray(parts) && parts.length > 0) {
          out.push({
            text: parts.filter((p) => typeof p === 'string').join(' '),
            actor: node.message?.author?.role === 'user' ? 'human' : 'chatgpt',
          });
        }
      }
    }
    return out;
  } catch {
    return parseGenericText(raw, 'chatgpt');
  }
}

function parseGenericText(
  raw: string,
  actor = 'human',
): Array<{ text: string; actor: string }> {
  return raw
    .split(/\n{2,}/)
    .map((chunk) => chunk.trim())
    .filter(Boolean)
    .map((text) => ({ text, actor }));
}
