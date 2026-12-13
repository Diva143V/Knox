import { invoke } from '@forge/bridge';

/** Unwraps Forge resolver payloads whether returned bare or in `{ body }`. */
export async function knoxInvoke<T>(
  functionKey: string,
  payload: Record<string, unknown> = {},
): Promise<T> {
  const raw: unknown = await invoke(functionKey, payload);
  if (raw !== null && typeof raw === 'object' && 'body' in raw) {
    return (raw as { body: T }).body;
  }
  return raw as T;
}