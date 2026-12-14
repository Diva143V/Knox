import { randomUUID } from 'node:crypto';
import type { DecisionEngine } from './decisionEngine';
import type {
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
): Promise<KnoxImportReport> {
  await storage.ensureReady();
  const idMap = new Map<string, string>();
  let importedDecisions = 0;
  let skippedDuplicates = 0;

  for (const item of bundle.decisions ?? []) {
    const existing = item.id ? await storage.getDecision(projectKey, item.id) : null;
    if (existing) {
      idMap.set(item.id, existing.id);
      skippedDuplicates += 1;
      continue;
    }

    const newId = item.id || randomUUID();
    const preserved: KnoxDecision = {
      ...item,
      id: newId,
      projectKey,
      actor: item.actor || 'import',
      kind: item.kind ?? 'decide',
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
    idMap.set(item.id, preserved.id);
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
  for (const member of bundle.roster ?? []) {
    await storage.upsertRosterMember({
      ...member,
      projectKey,
    });
    importedRoster += 1;
  }

  return {
    importedDecisions,
    importedRelations,
    importedRoster,
    skippedDuplicates,
  };
}
