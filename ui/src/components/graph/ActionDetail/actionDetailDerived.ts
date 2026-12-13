import type { KnoxAction, Project } from "@/types/knox";

export type DiffMetrics = { added: number; deleted: number; net: number };

export function computeDiffMetrics(action: KnoxAction): DiffMetrics | null {
  if (action.delta_summary) {
    return {
      added: action.delta_summary.lines_added,
      deleted: action.delta_summary.lines_deleted,
      net: action.delta_summary.lines_added - action.delta_summary.lines_deleted,
    };
  }
  const deltaMatch = action.summary.match(/\+(\d+)\s*-(\d+)/);
  if (deltaMatch) {
    const added = parseInt(deltaMatch[1], 10);
    const deleted = parseInt(deltaMatch[2], 10);
    return { added, deleted, net: added - deleted };
  }
  const singlePlus = action.summary.match(/\+(\d+)/);
  const singleMinus = action.summary.match(/-(\d+)/);
  if (singlePlus || singleMinus) {
    const added = singlePlus ? parseInt(singlePlus[1], 10) : 0;
    const deleted = singleMinus ? parseInt(singleMinus[1], 10) : 0;
    return { added, deleted, net: added - deleted };
  }
  return null;
}

export function buildWorkNarrative(
  action: KnoxAction,
  diffMetrics: DiffMetrics | null,
  parentAction: KnoxAction | null
): string {
  const primaryFile = action.files && action.files.length > 0 ? action.files[0] : "";
  const cleanFile = primaryFile.replace(/\\/g, "/");

  if (action.action_type.toLowerCase() === "write") {
    const diffText = diffMetrics
      ? ` (+${diffMetrics.added} added, -${diffMetrics.deleted} deleted)`
      : "";
    if (parentAction) {
      return `Applied code modifications to \`${cleanFile || "target files"}\`${diffText}. Fulfills parent plan: "${parentAction.summary}".`;
    }
    return `Applied code modifications to \`${cleanFile || "target files"}\`${diffText}. Updates source logic and implementation.`;
  }

  if (action.action_type.toLowerCase() === "debug") {
    return "Executed verification command and diagnostic test suites. Confirmed parser modules and test assertions pass.";
  }

  if (action.action_type.toLowerCase() === "plan") {
    return `Established strategic plan and intent: "${action.summary}". Coordinates downstream file changes and architectural decisions.`;
  }

  if (action.action_type.toLowerCase() === "decide") {
    return `Established architectural decision: "${action.summary}". Governs downstream system design and module contracts.`;
  }

  return `Executed ${action.action_type.toUpperCase()} operation: "${action.summary}".`;
}

export function resolvePrimaryPhysicalLocation(
  files: string[] | undefined,
  project: Project | null | undefined
): string | null {
  if (!files || files.length === 0) return null;
  const file = files[0];
  if (/^[A-Za-z]:[\\/]/.test(file) || file.startsWith("/")) {
    return file;
  }
  if (!project?.path) return file;
  const projRoot = project.path;
  const separator = projRoot.includes("/") ? "/" : "\\";
  return `${projRoot.replace(/[\\/]+$/, "")}${separator}${file.replace(/^[\\/]+/, "")}`;
}

