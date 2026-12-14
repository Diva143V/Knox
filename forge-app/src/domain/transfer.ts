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
    const saved = await decisions.recordDecision({
      projectKey,
      issueKey: item.issueKey ?? null,
      actor: item.actor || 'import',
      kind: item.kind ?? 'decide',
      summary: item.summary,
      rationale: item.rationale ?? null,
      rejectedAlternatives: item.rejectedAlternatives ?? [],
      files: item.files ?? [],
      tags: item.tags ?? [],
      symbols: item.symbols ?? [],
      contextSummary: item.contextSummary ?? null,
      significance: item.significance ?? 'major',
      commitSha: item.commitSha ?? null,
      confluencePageId: item.confluencePageId ?? null,
    });
    idMap.set(item.id, saved.id);
    if ((saved.seenCount ?? 1) > 1) skippedDuplicates += 1;
    else importedDecisions += 1;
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
