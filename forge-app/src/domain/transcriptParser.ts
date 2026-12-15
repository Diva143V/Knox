import type { DecisionKind } from './types';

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
  repositorySlug?: string | null;
  prNumber?: number | null;
  confidence: number;
  ruleId: string;
}

export interface RawTranscriptItem {
  text: string;
  actor: string;
  files?: string[];
  commitSha?: string;
}

/**
 * Detects the transcript or log format from raw input text.
 */
export function detectFormat(raw: string): Exclude<IngestToolName, 'auto'> {
  const trimmed = raw.trim();
  if (!trimmed) return 'generic';

  if (/^commit [0-9a-f]{7,40}\b/m.test(trimmed) || /^COMMIT_START/m.test(trimmed)) {
    return 'git';
  }
  if (trimmed.includes('"step_index"') && trimmed.includes('"type"')) {
    return 'antigravity';
  }
  if (
    trimmed.includes('"composerData"') ||
    trimmed.includes('"bubbleId"') ||
    trimmed.includes('"codeBlocks"')
  ) {
    return 'cursor';
  }
  if (
    trimmed.includes('"tool_use"') ||
    trimmed.includes('"chat_messages"') ||
    trimmed.includes('"sender":"human"')
  ) {
    return 'claude';
  }
  if (trimmed.includes('"mapping"') && trimmed.includes('"author"')) {
    return 'chatgpt';
  }
  return 'generic';
}

/**
 * Deterministically parses and classifies a transcript or log into Knox entries.
 */
export function parseTranscript(
  raw: string,
  toolHint: IngestToolName = 'auto',
  actorOverride?: string,
): { format: Exclude<IngestToolName, 'auto'>; entries: ParsedIngestEntry[] } {
  const format = toolHint === 'auto' ? detectFormat(raw) : toolHint;
  let rawTexts: RawTranscriptItem[] = [];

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

  const rawEntries: ParsedIngestEntry[] = [];
  for (const item of rawTexts) {
    const classified = classifyByRules(
      item.text,
      actorOverride?.trim() || item.actor || format,
      item.files,
      item.commitSha,
    );
    if (classified) {
      const vcs = extractGitHubVcsLinks(item.text);
      if (vcs.repositorySlug) {
        classified.repositorySlug = vcs.repositorySlug;
        classified.prNumber = vcs.prNumber;
        classified.commitSha = classified.commitSha ?? vcs.commitSha;
        if (!classified.tags.includes('source:github')) {
          classified.tags = [...classified.tags, 'source:github'];
        }
      }
      rawEntries.push(classified);
    }
  }

  return { format, entries: groupRelatedEntries(rawEntries) };
}

/**
 * Extracts GitHub repository slug, PR number, and commit SHA from text.
 */
export function extractGitHubVcsLinks(text: string): {
  repositorySlug: string | null;
  prNumber: number | null;
  commitSha: string | null;
} {
  const prMatch = text.match(/https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/pull\/(\d+)/i);
  const commitMatch = text.match(
    /https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/commit\/([0-9a-f]{7,40})/i,
  );
  return {
    repositorySlug: prMatch?.[1] ?? commitMatch?.[1] ?? null,
    prNumber: prMatch?.[2] ? Number(prMatch[2]) : null,
    commitSha: commitMatch?.[2] ?? null,
  };
}

/**
 * Classifies a text chunk into a Knox decision, open question, rule, or note using deterministic rules.
 */
export function classifyByRules(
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

  // R08: workaround / temporary hack -> doubt
  if (/\b(workaround|hack|temporary|temp fix|kludge|bypass)\b/i.test(lower)) {
    return {
      kind: 'doubt',
      actor,
      summary: clean.slice(0, 180),
      rationale: clean.length > 180 ? clean : null,
      rejectedAlternatives: [],
      files,
      tags: ['ingested', 'workaround'],
      commitSha: commitSha ?? null,
      confidence: 0.75,
      ruleId: 'R08',
    };
  }

  // R03: dependency / package / version decision
  if (/\b(upgrade|downgrade|dependency|package|npm|pnpm|cargo|library|sdk)\b/i.test(lower)) {
    return {
      kind: 'decide',
      actor,
      summary: clean.slice(0, 180),
      rationale: clean.length > 180 ? clean : null,
      rejectedAlternatives: extractRejected(clean),
      files,
      tags: ['ingested', 'dependency'],
      commitSha: commitSha ?? null,
      confidence: 0.78,
      ruleId: 'R03',
    };
  }

  // R09: performance / caching / latency / timeout trade-off
  if (/\b(performance|latency|cache|caching|timeout|memory|bottleneck|optimize)\b/i.test(lower)) {
    return {
      kind: 'decide',
      actor,
      summary: clean.slice(0, 180),
      rationale: clean.length > 180 ? clean : null,
      rejectedAlternatives: extractRejected(clean),
      files,
      tags: ['ingested', 'performance'],
      commitSha: commitSha ?? null,
      confidence: 0.78,
      ruleId: 'R09',
    };
  }

  // R02: structural refactor / extract / rename
  if (/\b(refactor|extract|split|rename|dedupe|consolidate|decouple)\b/i.test(lower)) {
    return {
      kind: 'note',
      actor,
      summary: clean.slice(0, 180),
      rationale: clean.length > 180 ? clean : null,
      rejectedAlternatives: [],
      files,
      tags: ['ingested', 'refactor'],
      commitSha: commitSha ?? null,
      confidence: 0.72,
      ruleId: 'R02',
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

/** ActionGrouper: merges consecutive entries from the same actor sharing kind & files. */
export function groupRelatedEntries(entries: ParsedIngestEntry[]): ParsedIngestEntry[] {
  const grouped: ParsedIngestEntry[] = [];
  for (const entry of entries) {
    const prev = grouped[grouped.length - 1];
    const sharesFile =
      prev &&
      prev.files.length > 0 &&
      entry.files.some((f) => prev.files.includes(f));
    if (prev && prev.actor === entry.actor && prev.kind === entry.kind && sharesFile) {
      prev.rationale = [prev.rationale || prev.summary, entry.summary].join('\n');
      prev.files = Array.from(new Set([...prev.files, ...entry.files]));
      prev.tags = Array.from(new Set([...prev.tags, ...entry.tags]));
      prev.rejectedAlternatives = Array.from(
        new Set([...prev.rejectedAlternatives, ...entry.rejectedAlternatives]),
      );
    } else {
      grouped.push({ ...entry });
    }
  }
  return grouped;
}

/**
 * Extracts up to 10 unique file paths mentioned in text.
 */
export function extractFilePaths(text: string): string[] {
  const matches = text.match(/(?:[a-zA-Z0-9_.-]+\/)+[a-zA-Z0-9_.-]+\.[a-zA-Z0-9]+/g) ?? [];
  return Array.from(new Set(matches.slice(0, 10)));
}

function extractRejected(text: string): string[] {
  const match = text.match(/(?:rejected|instead of|avoid)\s*:?\s*([^\n.;]+)/i);
  return match?.[1] ? [match[1].trim()] : [];
}

/**
 * Parses git log output into raw transcript items.
 */
export function parseGitLog(raw: string): RawTranscriptItem[] {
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

/**
 * Parses Antigravity JSONL or Claude chat JSON lines into raw transcript items.
 */
export function parseJsonLinesOrChat(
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

/**
 * Parses Cursor Composer JSON exports into raw transcript items.
 */
export function parseCursorJson(raw: string): Array<{ text: string; actor: string }> {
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

/**
 * Parses ChatGPT conversation JSON exports into raw transcript items.
 */
export function parseChatGptJson(raw: string): Array<{ text: string; actor: string }> {
  try {
    const parsed = JSON.parse(raw) as Array<{
      mapping?: Record<
        string,
        { message?: { author?: { role?: string }; content?: { parts?: string[] } } }
      >;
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

/**
 * Splits generic plain text or Markdown into paragraph-level transcript items.
 */
export function parseGenericText(
  raw: string,
  actor = 'human',
): Array<{ text: string; actor: string }> {
  return raw
    .split(/\n{2,}/)
    .map((chunk) => chunk.trim())
    .filter(Boolean)
    .map((text) => ({ text, actor }));
}
