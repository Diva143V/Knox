import { ForgeJiraAdapter } from '../adapters/forgeJiraAdapter.js';
import { ForgeSqlStorageAdapter } from '../adapters/forgeSqlStorage.js';
import { syncKnoxIssueLinksToJira } from '../domain/issueLinkSync.js';
import type { JiraPort, StoragePort } from '../domain/types.js';

export interface LifecycleHandlerDeps {
  storage: StoragePort;
  jira: JiraPort;
}

/** Runs Forge SQL migrations and best-effort Jira issue-link sync on install/upgrade. */
export function createLifecycleHandler(deps: LifecycleHandlerDeps) {
  return async function onAppLifecycle(_event: unknown): Promise<void> {
    await deps.storage.ensureReady();
    await syncKnoxIssueLinksToJira(deps.storage, deps.jira, (message, error) => {
      console.warn(message, error);
    });
  };
}

const defaultDeps: LifecycleHandlerDeps = {
  storage: new ForgeSqlStorageAdapter(),
  jira: new ForgeJiraAdapter(),
};

export const onAppLifecycle = createLifecycleHandler(defaultDeps);