import Resolver from '@forge/resolver';
import { ForgeSqlStorageAdapter } from '../adapters/forgeSqlStorage.js';
import type { StoragePort } from '../domain/types.js';

/** Runs Forge SQL migrations when the app is installed or upgraded. */
export function createLifecycleHandler(storage: StoragePort) {
  return async function onAppLifecycle(_event: unknown): Promise<void> {
    await storage.ensureReady();
  };
}

export const onAppLifecycle = createLifecycleHandler(new ForgeSqlStorageAdapter());

function createEmptyUiResolver(): ReturnType<Resolver['getDefinitions']> {
  const resolver = new Resolver();
  resolver.define('health', async () => ({ ok: true, module: 'knox-wiring' }));
  return resolver.getDefinitions();
}

/** UI Kit resolver wiring placeholder until T-B3 project page resolver ships. */
export const projectPageHandler = createEmptyUiResolver();

/** UI Kit resolver wiring placeholder until T-B4 issue panel resolver ships. */
export const issuePanelHandler = createEmptyUiResolver();