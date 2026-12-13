import { invoke } from '@forge/bridge';

export async function knoxInvoke<T>(
  resolverName: string,
  payload: Record<string, unknown>,
): Promise<T> {
  return (await invoke(resolverName, payload)) as T;
}

type ProductCtx = {
  extension?: { project?: { key?: string }; issue?: { key?: string } };
  platformContext?: { projectKey?: string; issueKey?: string };
} | null | undefined;

export function extractProjectKeyFromContext(ctx: ProductCtx): string | undefined {
  return ctx?.extension?.project?.key ?? ctx?.platformContext?.projectKey;
}

export function extractIssueKeyFromContext(ctx: ProductCtx): string | undefined {
  return ctx?.extension?.issue?.key ?? ctx?.platformContext?.issueKey;
}
