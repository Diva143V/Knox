import { ForgeSqlStorageAdapter } from '../adapters/forgeSqlStorage.js';
import type { StoragePort } from '../domain/types.js';

/** Runs Forge SQL migrations when the app is installed or upgraded. */
export function createLifecycleHandler(storage: StoragePort) {
  return async function onAppLifecycle(_event: unknown): Promise<void> {
    await storage.ensureReady();
  };
}

export const onAppLifecycle = createLifecycleHandler(new ForgeSqlStorageAdapter());