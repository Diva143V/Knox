/** Shared pure normalization and tokenization helpers for Knox domain modules. */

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
