//! Pure path normalization and project-scoping helpers (shared across store & views).

import type { KnoxAction, Project, RecentProject } from "@/types/knox";

export interface ScopedProjectRef {
  name: string;
  path: string;
  id?: string;
}

export function normalizeFilesystemPath(path: string): string {
  return path.trim().toLowerCase().replace(/\\/g, "/");
}

export function pathsEqual(a: string, b: string): boolean {
  return normalizeFilesystemPath(a) === normalizeFilesystemPath(b);
}

export function folderNameFromPath(path: string): string {
  const trimmed = path.trim();
  const parts = trimmed.replace(/\\/g, "/").split("/");
  return parts.filter(Boolean).pop() || trimmed;
}

export function recentProjectFromPath(path: string): RecentProject {
  const trimmed = path.trim();
  return { name: folderNameFromPath(trimmed), path: trimmed };
}

export function projectStubFromPath(path: string, id = "scope"): Project {
  const trimmed = path.trim();
  return { id, name: folderNameFromPath(trimmed), path: trimmed, created_at: "" };
}

export function isTemporaryProject(project: Pick<Project, "path" | "name">): boolean {
  const norm = normalizeFilesystemPath(project.path);
  const name = project.name.toLowerCase();
  return (
    norm.includes("/temp/") ||
    norm.includes("/appdata/local/temp") ||
    norm.includes("/tmp/") ||
    norm.includes("/tests/") ||
    name.startsWith("tmp") ||
    name.includes("verification") ||
    name.includes("temp")
  );
}

export function actionMatchesProjectScope(
  action: KnoxAction,
  scopePath: string,
  projectName?: string
): boolean {
  const normScope = normalizeFilesystemPath(scopePath);
  const folderName = folderNameFromPath(normScope).toLowerCase();
  const projName = (projectName ?? folderName).toLowerCase();
  const hasMatchingFile =
    Boolean(action.files) &&
    action.files.some((f) => {
      const normF = normalizeFilesystemPath(f);
      return normF.startsWith(normScope) || normF.includes(folderName);
    });
  const matchesTag =
    Boolean(action.tags) &&
    action.tags.some((t) => t.toLowerCase() === projName || t.toLowerCase().includes(folderName));
  const matchesSummary = action.summary.toLowerCase().includes(projName);
  return hasMatchingFile || matchesTag || matchesSummary;
}

export function getMatchingProjectForAction(
  action: KnoxAction,
  projects: Project[],
  activeScope: string | null
): Project | null {
  if (!projects || projects.length === 0) {
    return activeScope ? projectStubFromPath(activeScope) : null;
  }
  for (const proj of projects) {
    const normProjPath = normalizeFilesystemPath(proj.path);
    const projName = proj.name.toLowerCase();
    if (
      action.files &&
      action.files.some((f) => {
        const normF = normalizeFilesystemPath(f);
        return normF.startsWith(normProjPath) || normF.includes(projName);
      })
    ) {
      return proj;
    }
  }
  for (const proj of projects) {
    const projName = proj.name.toLowerCase();
    if (
      (action.tags && action.tags.some((t) => t.toLowerCase() === projName)) ||
      action.summary.toLowerCase().includes(projName)
    ) {
      return proj;
    }
  }
  return projects[0] ?? null;
}

export function mergeTrackedAndRecentProjects(
  projects: Project[],
  recentProjects: RecentProject[]
): ScopedProjectRef[] {
  const map = new Map<string, ScopedProjectRef>();
  for (const p of projects) {
    map.set(normalizeFilesystemPath(p.path), { name: p.name, path: p.path, id: p.id });
  }
  for (const r of recentProjects) {
    const key = normalizeFilesystemPath(r.path);
    if (!map.has(key)) map.set(key, { name: r.name, path: r.path });
  }
  return Array.from(map.values());
}

export function resolveScopedProject(
  activeScope: string | null,
  available: ScopedProjectRef[]
): ScopedProjectRef | null {
  if (activeScope) {
    const match = available.find((p) => pathsEqual(p.path, activeScope));
    if (match) return match;
    return { ...recentProjectFromPath(activeScope), id: "active-scope" };
  }
  return available[0] ?? null;
}

export function mergeRecentProjectLists(
  currentRecent: RecentProject[],
  trackedProjects: Project[],
  max = 8
): RecentProject[] {
  const merged = [...currentRecent];
  for (const tp of trackedProjects) {
    const normPath = normalizeFilesystemPath(tp.path);
    if (!merged.some((r) => normalizeFilesystemPath(r.path) === normPath)) {
      merged.push({ name: tp.name, path: tp.path });
    }
  }
  return merged.slice(0, max);
}

export function filterActionsByScope(actions: KnoxAction[], scopePath: string | null): KnoxAction[] {
  if (!scopePath) return actions;
  const folderName = folderNameFromPath(scopePath);
  return actions.filter((a) => actionMatchesProjectScope(a, scopePath, folderName));
}

export function countActionsForScope(
  actions: KnoxAction[],
  project: Pick<ScopedProjectRef, "path" | "name">
): number {
  return actions.filter((a) => actionMatchesProjectScope(a, project.path, project.name)).length;
}

export function scopedProjectsForGraph(
  projects: Project[],
  recentProjects: RecentProject[],
  activeProjectScope: string | null
): Project[] {
  let activeProjects: Project[];
  if (projects.length > 0) {
    activeProjects = [...projects];
  } else if (recentProjects.length > 0) {
    activeProjects = recentProjects.map((r, idx) => ({
      id: `recent-${idx}`,
      name: r.name,
      path: r.path,
      created_at: new Date().toISOString(),
    }));
  } else {
    activeProjects = [];
  }
  if (!activeProjectScope) return activeProjects;
  const matched = activeProjects.filter((p) => pathsEqual(p.path, activeProjectScope));
  if (matched.length > 0) return matched;
  return [projectStubFromPath(activeProjectScope, "scoped-custom")];
}