import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const {
  prepareMock,
  preparedStatement,
  runnerChain,
  requestJiraMock,
  requestConfluenceMock,
} = vi.hoisted(() => {
  const preparedStatement = {
    bindParams: vi.fn().mockReturnThis(),
    execute: vi.fn().mockResolvedValue({ rows: [] }),
  };
  const prepareMock = vi.fn().mockReturnValue(preparedStatement);
  const runnerChain = {
    enqueue: vi.fn().mockReturnThis(),
    run: vi.fn().mockResolvedValue(undefined),
  };
  const requestJiraMock = vi.fn();
  const requestConfluenceMock = vi.fn();
  return {
    prepareMock,
    preparedStatement,
    runnerChain,
    requestJiraMock,
    requestConfluenceMock,
  };
});

vi.mock('@forge/sql', () => ({
  sql: {
    prepare: prepareMock,
  },
  migrationRunner: runnerChain,
}));

vi.mock('@forge/api', () => {
  const client = {
    requestJira: requestJiraMock,
    requestConfluence: requestConfluenceMock,
  };
  const route = (strings: TemplateStringsArray, ...values: unknown[]) =>
    strings.reduce((acc, s, i) => acc + s + (i < values.length ? String(values[i]) : ''), '');
  return {
    default: {
      asUser: () => client,
      asApp: () => client,
    },
    route,
  };
});

import { ForgeConfluenceAdapter } from '../adapters/forgeConfluenceAdapter';
import { ForgeJiraAdapter } from '../adapters/forgeJiraAdapter';
import { ForgeSqlStorageAdapter } from '../adapters/forgeSqlStorage';

describe('ForgeSqlStorageAdapter LIMIT bounds', () => {
  beforeEach(() => {
    prepareMock.mockClear();
    preparedStatement.bindParams.mockClear();
    preparedStatement.execute.mockClear();
    preparedStatement.execute.mockResolvedValue({ rows: [] });
  });

  it('bounds listDecisions to LIMIT 500 when limit is omitted or in-memory filtering is needed', async () => {
    const storage = new ForgeSqlStorageAdapter();

    await storage.listDecisions({ projectKey: 'KNOX' });
    expect(prepareMock).toHaveBeenCalledWith(expect.stringContaining('LIMIT 500'));

    prepareMock.mockClear();
    await storage.listDecisions({
      projectKey: 'KNOX',
      text: 'oauth',
      limit: 10,
    });
    expect(prepareMock).toHaveBeenCalledWith(expect.stringContaining('LIMIT 500'));

    prepareMock.mockClear();
    await storage.listDecisions({
      projectKey: 'KNOX',
      limit: 25,
    });
    expect(prepareMock).toHaveBeenCalledWith(expect.stringContaining('LIMIT 25'));
  });

  it('bounds listIssueLinkedDecisions to LIMIT 200, listRelations to LIMIT 1000, and listRosterMembers to LIMIT 200', async () => {
    const storage = new ForgeSqlStorageAdapter();

    await storage.listIssueLinkedDecisions();
    expect(prepareMock).toHaveBeenCalledWith(expect.stringContaining('LIMIT 200'));

    prepareMock.mockClear();
    await storage.listRelations('KNOX');
    expect(prepareMock).toHaveBeenCalledWith(expect.stringContaining('LIMIT 1000'));

    prepareMock.mockClear();
    await storage.listRosterMembers('KNOX');
    expect(prepareMock).toHaveBeenCalledWith(expect.stringContaining('LIMIT 200'));
  });
});

function makeResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
  statusText = status === 200 ? 'OK' : 'Error',
) {
  const normalizedHeaders = new Map<string, string>(
    Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]),
  );
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText,
    headers: {
      get: (name: string) => normalizedHeaders.get(name.toLowerCase()) ?? null,
    },
    json: vi.fn().mockResolvedValue(body),
    text: vi.fn().mockResolvedValue(typeof body === 'string' ? body : JSON.stringify(body)),
  };
}

describe('ForgeJiraAdapter and ForgeConfluenceAdapter 429/5xx resilience', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    requestJiraMock.mockReset();
    requestConfluenceMock.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('retries Jira GET on 429 honoring Retry-After header and succeeds', async () => {
    requestJiraMock
      .mockResolvedValueOnce(makeResponse(429, 'Rate limited', { 'Retry-After': '1' }, 'Too Many Requests'))
      .mockResolvedValueOnce(
        makeResponse(200, {
          key: 'KNOX',
          name: 'Knox Project',
          issueTypes: [{ name: 'Task', subtask: false }],
        }),
      );

    const jira = new ForgeJiraAdapter();
    const promise = jira.getProjectDetails('KNOX');

    // Before 1000ms elapses, the retry should not have fired yet
    await vi.advanceTimersByTimeAsync(900);
    expect(requestJiraMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(150);
    const project = await promise;

    expect(project.key).toBe('KNOX');
    expect(requestJiraMock).toHaveBeenCalledTimes(2);
    expect(requestJiraMock.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
  });

  it('retries Jira GET on 5xx up to 2 retries and throws on exhaustion', async () => {
    requestJiraMock
      .mockResolvedValueOnce(makeResponse(503, 'Unavailable', {}, 'Service Unavailable'))
      .mockResolvedValueOnce(makeResponse(502, 'Bad Gateway', {}, 'Bad Gateway'))
      .mockResolvedValueOnce(
        makeResponse(200, {
          key: 'KNOX',
          name: 'Knox Project',
          issueTypes: [],
        }),
      );

    const jira = new ForgeJiraAdapter();
    const okPromise = jira.getProjectDetails('KNOX');
    await vi.runAllTimersAsync();
    const project = await okPromise;

    expect(project.name).toBe('Knox Project');
    expect(requestJiraMock).toHaveBeenCalledTimes(3);

    requestJiraMock.mockReset();
    requestJiraMock.mockResolvedValue(makeResponse(500, 'Server Error', {}, 'Internal Server Error'));

    const failResult = jira.getProjectDetails('KNOX').catch((err: unknown) => err);
    await vi.runAllTimersAsync();
    const err = await failResult;
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain('Jira project lookup failed (500): Server Error');
    expect(requestJiraMock).toHaveBeenCalledTimes(3);
  });

  it('does not retry non-idempotent Jira POST requests on 5xx', async () => {
    requestJiraMock.mockResolvedValueOnce(makeResponse(500, 'Server Error', {}, 'Internal Server Error'));

    const jira = new ForgeJiraAdapter();
    await expect(
      jira.createAndAssignIssue({
        projectKey: 'KNOX',
        issueType: 'Task',
        summary: 'Test issue',
      }),
    ).rejects.toThrow('Jira issue creation failed (500): Server Error');

    expect(requestJiraMock).toHaveBeenCalledTimes(1);
  });

  it('retries Confluence getPage on 429 and 5xx and throws when exhausted', async () => {
    requestConfluenceMock
      .mockResolvedValueOnce(makeResponse(429, 'Slow down', { 'Retry-After': '1' }, 'Too Many Requests'))
      .mockResolvedValueOnce(makeResponse(503, 'Busy', {}, 'Service Unavailable'))
      .mockResolvedValueOnce(
        makeResponse(200, {
          id: '12345',
          title: 'Architecture Spec',
          spaceId: 'ENG',
          body: { storage: { value: '<p>Hello Knox</p>' } },
        }),
      );

    const confluence = new ForgeConfluenceAdapter();
    const okPromise = confluence.getPage('12345');
    await vi.runAllTimersAsync();
    const page = await okPromise;

    expect(page).toEqual({
      id: '12345',
      title: 'Architecture Spec',
      spaceId: 'ENG',
      bodyText: 'Hello Knox',
    });
    expect(requestConfluenceMock).toHaveBeenCalledTimes(3);
    expect(requestConfluenceMock.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);

    requestConfluenceMock.mockReset();
    requestConfluenceMock.mockResolvedValue(makeResponse(502, 'Bad Gateway', {}, 'Bad Gateway'));

    const failResult = confluence.getPage('12345').catch((err: unknown) => err);
    await vi.runAllTimersAsync();
    const err = await failResult;
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain('Confluence page fetch failed (502 Bad Gateway)');
    expect(requestConfluenceMock).toHaveBeenCalledTimes(3);
  });
});
