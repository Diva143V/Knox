export const isTauri =
  typeof window !== "undefined" &&
  ("__TAURI_INTERNALS__" in window || "__TAURI__" in window);

export const isDemo = import.meta.env.VITE_DEMO === "1" || !isTauri;

export function ensureRuntime(operation: string): void {
  if (!isTauri && !isDemo) {
    throw new Error(
      `Knox Desktop runtime error: '${operation}' requires Tauri IPC. For web development preview, run with VITE_DEMO=1.`
    );
  }
}

export function formatTransportError(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}