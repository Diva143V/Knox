export function warnGraphStorage(scope: string, err: unknown): void {
  console.warn(`[KnoxGraph] localStorage ${scope}:`, err);
}
