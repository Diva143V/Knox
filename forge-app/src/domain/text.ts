/** Shared pure normalization, tokenization, and path-matching helpers for Knox domain modules. */

export function normalizeList(items?: string[]): string[] {
  if (!items) return [];
  return Array.from(new Set(items.map((item) => item.trim()).filter(Boolean)));
}

export function normalizePaths(paths?: string[]): string[] {
  if (!paths) return [];
  return Array.from(
    new Set(
      paths
        .map((p) => p.trim().replace(/\\/g, '/'))
        .filter(Boolean),
    ),
  );
}

export function tokenize(text: string, minLength = 2): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9_./-]+/)
    .filter((token) => token.length >= minLength);
}

/**
 * Checks whether `filePath` matches `pattern` on a path-segment boundary
 * (e.g. `src/app` matches `src/app/index.ts`, not `src/apple.ts`).
 */
export function matchesPathPrefix(filePath: string, pattern: string): boolean {
  const file = filePath.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  const cleanPattern = pattern.trim().replace(/\\/g, '/').replace(/\*+$/, '').replace(/\/+$/, '');
  if (!file || !cleanPattern) return false;
  return file === cleanPattern || file.startsWith(`${cleanPattern}/`);
}
