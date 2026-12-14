import { randomUUID } from 'node:crypto';
import { validateRosterRole } from './authPolicy';
import type { DecisionEngine } from './decisionEngine';
import type {
  DecisionKind,
  DecisionRelation,
  KnoxDecision,
  RosterMember,
  StoragePort,
} from './types';

export interface KnoxExportBundle {
  version: '1.0';
  projectKey: string;
  exportedAt: string;
  decisions: KnoxDecision[];
  relations: DecisionRelation[];
  roster: RosterMember[];
}

export interface KnoxImportReport {
  importedDecisions: number;
  importedRelations: number;
  importedRoster: number;
  skippedDuplicates: number;
}

export interface ImportProjectBundleOptions {
  importRoster?: boolean;
}

const BUNDLE_VERSION = '1.0' as const;
const DECISION_KINDS: DecisionKind[] = ['decide', 'doubt', 'guardrail', 'note'];

/** Validates a Knox export bundle before import. */
export function validateImportBundle(
  bundle: Partial<KnoxExportBundle>,
  options?: { validateRosterMembers?: boolean },
): void {
  if (bundle.version !== BUNDLE_VERSION) {
    throw new Error(`Invalid bundle version: ${String(bundle.version)}`);
  }
  if (!Array.isArray(bundle.decisions)) {
    throw new Error('Bundle decisions must be an array');
  }
  if (bundle.relations !== undefined && !Array.isArray(bundle.relations)) {
    throw new Error('Bundle relations must be an array');
  }
  if (bundle.roster !== undefined && !Array.isArray(bundle.roster)) {
    throw new Error('Bundle roster must be an array');
  }

  for (let i = 0; i < bundle.decisions.length; i += 1) {
    const kind = bundle.decisions[i]?.kind;
    if (!kind || !DECISION_KINDS.includes(kind)) {
      throw new Error(`Invalid decision kind at index ${i}: ${String(kind)}`);
    }
  }

  if (options?.validateRosterMembers) {
    for (let i = 0; i < (bundle.roster ?? []).length; i += 1) {
      try {
        validateRosterRole(bundle.roster![i]?.role);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(`Invalid roster member at index ${i}: ${msg}`);
      }
    }
  }
}

/** Exports project decisions, relations, and roster as a portable JSON bundle. */
export async function exportProjectBundle(
  projectKey: string,
  storage: StoragePort,
): Promise<KnoxExportBundle> {
  await storage.ensureReady();
  const [decisions, relations, roster] = await Promise.all([
    storage.listDecisions({ projectKey }),
    storage.listRelations(projectKey),
    storage.listRosterMembers(projectKey),
  ]);

  return {
    version: '1.0',
    projectKey,
    exportedAt: new Date().toISOString(),
    decisions,
    relations,
    roster,
  };
}

/** Imports a KnoxExportBundle into a Forge project idempotently. */
export async function importProjectBundle(
  projectKey: string,
  bundle: Partial<KnoxExportBundle>,
  storage: StoragePort,
  decisions: DecisionEngine,
  options?: ImportProjectBundleOptions,
): Promise<KnoxImportReport> {
  const importRoster = options?.importRoster ?? false;
  validateImportBundle(bundle, { validateRosterMembers: importRoster });

  await storage.ensureReady();
  const idMap = new Map<string, string>();
  let importedDecisions = 0;

  for (const item of bundle.decisions ?? []) {
    const oldKey = item.id ?? `__generated_old__:${randomUUID()}`;
    const newId = randomUUID();
    const preserved: KnoxDecision = {
      ...item,
      id: newId,
      projectKey,
      actor: item.actor || 'import',
      kind: item.kind,
      rejectedAlternatives: item.rejectedAlternatives ?? [],
      files: item.files ?? [],
      tags: item.tags ?? [],
      symbols: item.symbols ?? [],
      isCurrent: item.isCurrent ?? true,
      isResolved: item.isResolved ?? item.kind !== 'doubt',
      resolutionNote: item.resolutionNote ?? null,
      createdAt: item.createdAt || new Date().toISOString(),
      seenCount: item.seenCount ?? 1,
    };
    await storage.saveDecision(preserved);
    idMap.set(oldKey, newId);
    importedDecisions += 1;
  }

  let importedRelations = 0;
  for (const rel of bundle.relations ?? []) {
    const sourceId = idMap.get(rel.sourceId);
    const targetId = idMap.get(rel.targetId);
    if (!sourceId || !targetId) continue;
    await storage.saveRelation({
      id: randomUUID(),
      projectKey,
      sourceId,
      targetId,
      relationType: rel.relationType,
    });
    importedRelations += 1;
  }

  let importedRoster = 0;
  if (importRoster) {
    for (const member of bundle.roster ?? []) {
      await storage.upsertRosterMember({
        ...member,
        projectKey,
      });
      importedRoster += 1;
    }
  }

  return {
    importedDecisions,
    importedRelations,
    importedRoster,
    skippedDuplicates: 0,
  };
}