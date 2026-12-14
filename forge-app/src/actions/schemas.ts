import { normalizeList, normalizePaths } from '../domain/text';
import type { DecisionKind, RelationType, RosterRole } from '../domain/types';

const DECISION_KINDS: DecisionKind[] = ['decide', 'doubt', 'guardrail', 'note'];
const ROSTER_ROLES: RosterRole[] = [
  'guardrail_owner',
  'doubt_resolver',
  'reviewer',
  'contributor',
];
const RELATION_TYPES: RelationType[] = [
  'depends_on',
  'implements',
  'verifies',
  'resolves',
  'contradicts',
  'supersedes',
  'relates_to',
];

function requireString(value: unknown, field: string): string {
  const str = typeof value === 'string' ? value.trim() : String(value ?? '').trim();
  if (!str) {
    throw new Error(`${field} is required`);
  }
  return str;
}

function optionalString(value: unknown): string | undefined {
  if (value == null) return undefined;
  const str = String(value).trim();
  return str || undefined;
}

export function parseCsvOrJsonArray(value: unknown): string[] | undefined {
  if (value == null || value === '') return undefined;
  if (Array.isArray(value)) {
    return normalizeList(value.map((item) => String(item)));
  }

  const raw = String(value).trim();
  if (raw.startsWith('[')) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        return normalizeList(parsed.map((item) => String(item)));
      }
    } catch {
      // Fall back to delimiter splitting below.
    }
  }

  return normalizeList(raw.split(/[,|]/));
}

export function parseDecisionKind(value: unknown): DecisionKind {
  const kind = requireString(value, 'kind') as DecisionKind;
  if (!DECISION_KINDS.includes(kind)) {
    throw new Error(`Invalid decision kind: ${kind}`);
  }
  return kind;
}

export function parseRosterRole(value: unknown): RosterRole {
  const role = requireString(value, 'role') as RosterRole;
  if (!ROSTER_ROLES.includes(role)) {
    throw new Error(`Invalid roster role: ${role}`);
  }
  return role;
}

export function parseRelationType(value: unknown): RelationType | undefined {
  const raw = optionalString(value);
  if (!raw) return undefined;
  const relationType = raw as RelationType;
  if (!RELATION_TYPES.includes(relationType)) {
    throw new Error(`Invalid relation type: ${relationType}`);
  }
  return relationType;
}

export function parseOptionalInteger(value: unknown, fallback: number): number {
  if (value == null || value === '') return fallback;
  const num = typeof value === 'number' ? value : Number.parseInt(String(value), 10);
  if (Number.isNaN(num) || num < 1) {
    throw new Error(`Invalid integer value: ${value}`);
  }
  return num;
}

export function parseFileList(value: unknown): string[] {
  const parsed = parseCsvOrJsonArray(value);
  return normalizePaths(parsed);
}

const CONTEXT_VIEWS = ['context', 'file', 'symbol', 'query', 'audit'] as const;
export type ContextViewMode = (typeof CONTEXT_VIEWS)[number];

export function parseContextView(value: unknown): ContextViewMode {
  const raw = optionalString(value);
  if (!raw) return 'context';
  if (!CONTEXT_VIEWS.includes(raw as ContextViewMode)) {
    throw new Error(`Invalid context view: ${raw}`);
  }
  return raw as ContextViewMode;
}

const INGEST_TOOLS = [
  'auto',
  'antigravity',
  'claude',
  'cursor',
  'chatgpt',
  'git',
  'generic',
] as const;
export type IngestToolOption = (typeof INGEST_TOOLS)[number];

export function parseIngestToolName(value: unknown): IngestToolOption {
  const raw = optionalString(value);
  if (!raw) return 'auto';
  if (!INGEST_TOOLS.includes(raw as IngestToolOption)) {
    throw new Error(`Invalid ingest toolHint: ${raw}`);
  }
  return raw as IngestToolOption;
}

export function parseOptionalBoolean(value: unknown, fallback = false): boolean {
  if (value == null || value === '') return fallback;
  if (typeof value === 'boolean') return value;
  const raw = String(value).trim().toLowerCase();
  if (raw === 'true' || raw === '1' || raw === 'yes') return true;
  if (raw === 'false' || raw === '0' || raw === 'no') return false;
  throw new Error(`Invalid boolean value: ${value}`);
}

export { requireString, optionalString };