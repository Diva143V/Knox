import type { DecisionEngine } from './decisionEngine';
import { updateDecisionInStorage } from './decisionStore';
import { matchesPathPrefix, normalizePaths, tokenize } from './text';
import type {
  GuardrailCheckResult,
  GuardrailFinding,
  KnoxDecision,
  StoragePort,
} from './types';

export type FrameworkPackName =
  | 'atlassian-forge'
  | 'react-ts'
  | 'rust-tauri'
  | 'security-auth';

/** Cap per kind when loading decisions for guardrail evaluation; sets truncated when exceeded. */
const GUARDRAIL_DECISION_LOAD_CAP = 500;

const FRAMEWORK_PACKS: Record<
  FrameworkPackName,
  Array<{ summary: string; rationale: string; rejectedAlternatives: string[]; files: string[]; tags: string[] }>
> = {
  'atlassian-forge': [
    {
      summary: 'Keep @forge/sql queries inside StoragePort adapter',
      rationale: 'Preserves testable domain seams without Forge runtime.',
      rejectedAlternatives: ['Inline sql.prepare calls in UI resolvers'],
      files: ['forge-app/src/adapters/forgeSqlStorage.ts', 'forge-app/src/resolvers/'],
      tags: ['forge', 'storage'],
    },
    {
      summary: 'Use api.asUser() for user-initiated Jira mutations',
      rationale: 'Enforces Jira user permissions and accurate reporter attribution.',
      rejectedAlternatives: ['Use api.asApp() for user ticket creation'],
      files: ['forge-app/src/adapters/forgeJiraAdapter.ts'],
      tags: ['forge', 'security'],
    },
  ],
  'react-ts': [
    {
      summary: 'Route all IPC/Bridge calls through KnoxUiPort adapter',
      rationale: 'Keeps components decoupled from @forge/bridge for local preview and testing.',
      rejectedAlternatives: ['Call invoke() directly inside React components', 'Use any types for DTOs'],
      files: ['forge-app/custom-ui/src/services/', 'forge-app/custom-ui/src/components/'],
      tags: ['react', 'typescript'],
    },
  ],
  'rust-tauri': [
    {
      summary: 'Contain all raw SQL inside src/storage/',
      rationale: 'Storage owns SQLite connections and migrations; commands orchestrate only.',
      rejectedAlternatives: ['Raw SQL outside storage', 'Import src/mcp from src/commands'],
      files: ['forge-app/src/storage/', 'forge-app/src/commands/'],
      tags: ['rust', 'architecture'],
    },
  ],
  'security-auth': [
    {
      summary: 'Never commit secrets or hardcode API tokens in source',
      rationale: 'Credentials must be injected via Forge environment/secret storage.',
      rejectedAlternatives: ['Hardcoded API token', 'Disable OAuth scope checks'],
      files: ['forge-app/src/', 'forge-app/manifest.yml'],
      tags: ['security', 'auth'],
    },
  ],
};

/**
 * Evaluates proposed file edits and git diffs against active guardrails,
 * rejected alternatives, unresolved doubts, and owner waivers.
 */
export class GuardrailMatcher {
  constructor(private readonly storage: StoragePort) {}

  async checkFiles(
    projectKey: string,
    files: string[],
    intent = '',
    issueKey?: string,
  ): Promise<GuardrailCheckResult> {
    await this.storage.ensureReady();
    const { decisions, truncated } = await loadGuardrailScopeDecisions(this.storage, projectKey);

    const normalizedTargets = normalizePaths(files);
    const intentLower = intent.toLowerCase();
    const findings: GuardrailFinding[] = [];

    for (const decision of decisions) {
      const matchedFiles = findOverlappingFiles(decision.files, normalizedTargets);
      const matchedRejected = findRejectedMatches(decision.rejectedAlternatives, intentLower);
      const isOpenDoubt = decision.kind === 'doubt' && !decision.isResolved;

      if (matchedFiles.length === 0 && matchedRejected.length === 0) {
        continue;
      }

      if (
        decision.kind !== 'guardrail' &&
        !isOpenDoubt &&
        matchedRejected.length === 0
      ) {
        continue;
      }

      const isWaived = Boolean(
        decision.waivedBy &&
          (!decision.waivedIssueKey || decision.waivedIssueKey === issueKey),
      );

      const severity = resolveFindingSeverity(
        decision,
        isWaived,
        matchedFiles.length > 0,
        matchedRejected.length > 0,
      );

      const reason = isWaived
        ? `[Waived by ${decision.waivedBy}: ${decision.waiveReason ?? 'approved'}] ${buildReason(decision, matchedFiles, matchedRejected, isOpenDoubt)}`
        : buildReason(decision, matchedFiles, matchedRejected, isOpenDoubt);

      findings.push({
        decision,
        reason,
        matchedFiles,
        matchedRejectedAlternatives: matchedRejected,
        severity,
        waived: isWaived,
      });
    }

    findings.sort((a, b) => {
      if (a.severity !== b.severity) return a.severity === 'blocker' ? -1 : 1;
      return b.matchedRejectedAlternatives.length - a.matchedRejectedAlternatives.length;
    });

    const hasBlocker = findings.some((f) => f.severity === 'blocker');
    const { unmatchedFiles, coverage } = computeCoverage(normalizedTargets, findings);

    return {
      passed: !hasBlocker,
      findings,
      unmatchedFiles,
      coverage,
      truncated,
    };
  }

  /** Evaluates a git unified diff (extracting changed paths and added lines) against guardrails. */
  async checkDiff(
    projectKey: string,
    diffText: string,
    commitSha?: string,
    issueKey?: string,
  ): Promise<GuardrailCheckResult & { parsedFiles: string[]; commitSha: string | null }> {
    const parsedFiles = extractFilesFromDiff(diffText);
    const addedIntent = diffText
      .split('\n')
      .filter((line) => line.startsWith('+') && !line.startsWith('+++'))
      .map((line) => line.slice(1))
      .join(' ');

    const result = await this.checkFiles(projectKey, parsedFiles, addedIntent, issueKey);
    return {
      ...result,
      parsedFiles,
      commitSha: commitSha?.trim() || null,
    };
  }

  /** Records an audit-trailed owner waiver on a guardrail without deleting it. */
  async waiveGuardrail(
    projectKey: string,
    decisionId: string,
    waivedBy: string,
    waiveReason: string,
    issueKey?: string | null,
  ): Promise<KnoxDecision> {
    await this.storage.ensureReady();
    const updated = await updateDecisionInStorage(this.storage, {
      projectKey,
      id: decisionId,
      waivedBy: waivedBy.trim(),
      waiveReason: waiveReason.trim(),
      waivedIssueKey: issueKey?.trim() || null,
    });
    if (!updated) {
      throw new Error(`Guardrail ${decisionId} not found in ${projectKey}`);
    }
    return updated;
  }

  /** Seeds starter guardrails for a chosen framework pack. */
  async applyFrameworkPack(
    projectKey: string,
    pack: FrameworkPackName,
    actor: string,
    decisions: DecisionEngine,
  ): Promise<KnoxDecision[]> {
    const rules = FRAMEWORK_PACKS[pack];
    if (!rules) {
      throw new Error(`Unknown framework pack: ${pack}`);
    }
    const created: KnoxDecision[] = [];
    for (const rule of rules) {
      created.push(
        await decisions.recordDecision({
          projectKey,
          actor,
          kind: 'guardrail',
          summary: rule.summary,
          rationale: rule.rationale,
          rejectedAlternatives: rule.rejectedAlternatives,
          files: rule.files,
          tags: [pack, ...rule.tags],
        }),
      );
    }
    return created;
  }
}

async function loadGuardrailScopeDecisions(
  storage: StoragePort,
  projectKey: string,
): Promise<{ decisions: KnoxDecision[]; truncated: boolean }> {
  const overfetch = GUARDRAIL_DECISION_LOAD_CAP + 1;

  const [guardrailRows, doubtRows] = await Promise.all([
    storage.listDecisions({
      projectKey,
      currentOnly: true,
      kind: 'guardrail',
      limit: overfetch,
    }),
    storage.listDecisions({
      projectKey,
      currentOnly: true,
      kind: 'doubt',
      isResolved: false,
      limit: overfetch,
    }),
  ]);

  let truncated = false;
  let guardrails = guardrailRows;
  if (guardrailRows.length > GUARDRAIL_DECISION_LOAD_CAP) {
    truncated = true;
    guardrails = guardrailRows.slice(0, GUARDRAIL_DECISION_LOAD_CAP);
  }
  let doubts = doubtRows;
  if (doubtRows.length > GUARDRAIL_DECISION_LOAD_CAP) {
    truncated = true;
    doubts = doubtRows.slice(0, GUARDRAIL_DECISION_LOAD_CAP);
  }

  const byId = new Map<string, KnoxDecision>();
  for (const row of [...guardrails, ...doubts]) {
    byId.set(row.id, row);
  }

  return { decisions: Array.from(byId.values()), truncated };
}

export function computeCoverage(
  normalizedTargets: string[],
  findings: GuardrailFinding[],
): { unmatchedFiles: string[]; coverage: GuardrailCheckResult['coverage'] } {
  if (normalizedTargets.length === 0) {
    return { unmatchedFiles: [], coverage: 'full' };
  }

  const covered = new Set<string>();
  for (const finding of findings) {
    for (const file of finding.matchedFiles) {
      covered.add(file);
    }
  }

  const unmatchedFiles = normalizedTargets.filter((t) => !covered.has(t));

  if (covered.size === 0) {
    return { unmatchedFiles, coverage: 'none' };
  }
  if (unmatchedFiles.length > 0) {
    return { unmatchedFiles, coverage: 'partial' };
  }
  return { unmatchedFiles: [], coverage: 'full' };
}

function resolveFindingSeverity(
  decision: KnoxDecision,
  isWaived: boolean,
  hasFileMatch: boolean,
  hasRejectedMatch: boolean,
): GuardrailFinding['severity'] {
  if (isWaived) return 'warning';
  if (decision.kind === 'guardrail' && hasFileMatch) return 'blocker';
  if (decision.kind === 'guardrail' && hasRejectedMatch) return 'blocker';
  if (hasRejectedMatch) return 'warning';
  return 'warning';
}

export function extractFilesFromDiff(diffText: string): string[] {
  const files = new Set<string>();
  for (const line of diffText.split('\n')) {
    const gitMatch = line.match(/^diff --git a\/.+ b\/(.+)$/);
    if (gitMatch?.[1]) {
      files.add(gitMatch[1].trim());
      continue;
    }
    const plusMatch = line.match(/^\+\+\+ b\/(.+)$/);
    if (plusMatch?.[1]) {
      files.add(plusMatch[1].trim());
    }
  }
  return Array.from(files);
}

function findOverlappingFiles(decisionFiles: string[], targetFiles: string[]): string[] {
  const matches: string[] = [];
  for (const target of targetFiles) {
    for (const pattern of decisionFiles) {
      if (matchesPathPrefix(target, pattern) || matchesPathPrefix(pattern, target)) {
        matches.push(target);
        break;
      }
    }
  }
  return matches;
}

export function findRejectedMatches(rejected: string[], intentLower: string): string[] {
  if (!intentLower) return [];
  return rejected.filter((alt) => {
    const phrase = alt.trim().toLowerCase();
    if (phrase && intentLower.includes(phrase)) return true;

    const tokens = tokenize(alt, 5);
    if (tokens.length < 2) return false;
    const hits = tokens.filter((t) => intentLower.includes(t)).length;
    return hits >= 2;
  });
}

function buildReason(
  decision: KnoxDecision,
  matchedFiles: string[],
  matchedRejected: string[],
  isOpenDoubt: boolean,
): string {
  const parts: string[] = [];
  if (matchedRejected.length > 0) {
    parts.push(`Matches rejected alternative(s): ${matchedRejected.join('; ')}`);
  }
  if (isOpenDoubt) {
    const scope = matchedFiles.length > 0 ? ` on ${matchedFiles.join(', ')}` : '';
    parts.push(`Open doubt${scope}: ${decision.summary}`);
  } else if (matchedFiles.length > 0) {
    parts.push(`Active ${decision.kind} covers ${matchedFiles.join(', ')}: ${decision.summary}`);
  }
  return parts.join(' | ');
}