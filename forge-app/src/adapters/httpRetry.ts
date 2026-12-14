export interface RetryableHttpResponse {
  ok: boolean;
  status: number;
  statusText: string;
  headers?: {
    get(name: string): string | null;
  };
}

export interface RetryRequestOptions {
  method?: string;
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  timeoutMs?: number;
}

const IDEMPOTENT_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function parseRetryAfterMs(
  headers: RetryableHttpResponse['headers'],
  maxDelayMs: number,
): number | null {
  const raw = headers?.get('Retry-After') ?? headers?.get('retry-after');
  if (!raw) return null;

  const trimmed = raw.trim();
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(maxDelayMs, Math.round(seconds * 1000));
  }

  const parsedDateMs = Date.parse(trimmed);
  if (Number.isFinite(parsedDateMs)) {
    return Math.min(maxDelayMs, Math.max(0, parsedDateMs - Date.now()));
  }

  return null;
}

function computeBackoffMs(attempt: number, baseDelayMs: number, maxDelayMs: number): number {
  const exp = Math.min(maxDelayMs, baseDelayMs * 2 ** attempt);
  const jitter = Math.floor(Math.random() * Math.max(1, Math.floor(exp * 0.25)));
  return Math.min(maxDelayMs, exp + jitter);
}

function createTimeoutSignal(timeoutMs: number): AbortSignal | undefined {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return AbortSignal.timeout(timeoutMs);
  }
  return undefined;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Executes a Forge HTTP request with bounded exponential backoff + jitter
 * for 429 (honoring Retry-After) and 5xx responses on idempotent methods.
 */
export async function fetchWithRetry<TResponse extends RetryableHttpResponse>(
  execute: (signal?: AbortSignal) => Promise<TResponse>,
  options?: RetryRequestOptions,
): Promise<TResponse> {
  const method = (options?.method ?? 'GET').toUpperCase();
  const maxRetries = options?.maxRetries ?? 2;
  const baseDelayMs = options?.baseDelayMs ?? 200;
  const maxDelayMs = options?.maxDelayMs ?? 5_000;
  const timeoutMs = options?.timeoutMs ?? 10_000;
  const isIdempotent = IDEMPOTENT_METHODS.has(method);

  for (let attempt = 0; ; attempt += 1) {
    const response = await execute(createTimeoutSignal(timeoutMs));

    const is429 = response.status === 429;
    const isRetryable5xx = isIdempotent && response.status >= 500 && response.status < 600;
    if ((!is429 && !isRetryable5xx) || attempt >= maxRetries) {
      return response;
    }

    const delayMs = is429
      ? (parseRetryAfterMs(response.headers, maxDelayMs) ??
        computeBackoffMs(attempt, baseDelayMs, maxDelayMs))
      : computeBackoffMs(attempt, baseDelayMs, maxDelayMs);

    await sleep(delayMs);
  }
}
