import { matchesPathPrefix, normalizePaths, tokenize } from './text.js';
import type {
  GuardrailCheckResult,
  GuardrailFinding,
  KnoxDecision,
  StoragePort,
} from './types.js';

/**
 * Evaluates proposed file edits and intent against active guardrails,
 * rejected alternatives, and unresolved doubts.
 */
export class GuardrailMatcher {
  constructor(private readonly storage: StoragePort) {}

  async checkFiles(
    projectKey: string,
    files: string[],
    intent = '',
  ): Promise<GuardrailCheckResult> {
    await this.storage.ensureReady();
    const decisions = await this.storage.listDecisions({
      projectKey,
      currentOnly: true,
    });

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

      const severity: GuardrailFinding['severity'] =
        matchedRejected.length > 0 || decision.kind === 'guardrail' ? 'blocker' : 'warning';

      const reason = buildReason(decision, matchedFiles, matchedRejected, isOpenDoubt);
      findings.push({
        decision,
        reason,
        matchedFiles,
        matchedRejectedAlternatives: matchedRejected,
        severity,
      });
    }

    findings.sort((a, b) => {
      if (a.severity !== b.severity) return a.severity === 'blocker' ? -1 : 1;
      return b.matchedRejectedAlternatives.length - a.matchedRejectedAlternatives.length;
    });

    const hasBlocker = findings.some((f) => f.severity === 'blocker');
    return {
      passed: !hasBlocker,
      findings,
    };
  }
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

function findRejectedMatches(rejected: string[], intentLower: string): string[] {
  if (!intentLower) return [];
  return rejected.filter((alt) => {
    const tokens = tokenize(alt, 3);
    if (tokens.length === 0) return false;
    const hits = tokens.filter((t) => intentLower.includes(t)).length;
    return hits >= Math.min(2, tokens.length);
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
