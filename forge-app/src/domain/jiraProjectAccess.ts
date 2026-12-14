import type { ProjectAccessPort } from './authPolicy';
import type { JiraPort } from './types';

export function createJiraProjectAccess(jira: JiraPort): ProjectAccessPort {
  return {
    async projectExists(projectKey: string): Promise<boolean> {
      try {
        await jira.getProjectDetails(projectKey);
        return true;
      } catch {
        return false;
      }
    },

    async canBrowse(projectKey: string, _accountId: string): Promise<boolean> {
      const perms = await jira.getProjectPermissions(projectKey);
      return perms.browse;
    },

    async canAdminister(projectKey: string, _accountId: string): Promise<boolean> {
      const perms = await jira.getProjectPermissions(projectKey);
      return perms.administer;
    },
  };
}