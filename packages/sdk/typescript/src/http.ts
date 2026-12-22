import type { GalaxyClientOptions, RequestOptions, RetryOptions } from './types.js';

/** HTTP failure, without retaining request URLs, credentials or request bodies. */
export class GalaxyApiError extends Error {
  readonly name = 'GalaxyApiError';
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    /** Wait the server asked for in a valid `Retry-After` header, in milliseconds. */
    public readonly retryAfterMs?: number,
  ) {
    super(message);
  }
}

/** Transport timeout or a non-JSON successful response. */
export class GalaxyTransportError extends Error {
  readonly name = 'GalaxyTransportError';
  constructor(public readonly code: 'TIMEOUT' | 'INVALID_RESPONSE', message: string) { super(message); }
}

const MAX_TIMER_MS = 2_147_483_647;
const DEFAULT_RETRY: Required<RetryOptions> = { maxRetries: 2, baseDelayMs: 500, maxDelayMs: 10_000 };

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH = '(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)';
const TIME = '(\\d{2}):(\\d{2}):(\\d{2})';
/** `Sun, 06 Nov 1994 08:49:37 GMT` — the only form a sender may use. */
const IMF_FIXDATE = new RegExp(`^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), (\\d{2}) ${MONTH} (\\d{4}) ${TIME} GMT$`);
/** `Sunday, 06-Nov-94 08:49:37 GMT` — obsolete, but recipients must accept it. */
const RFC850_DATE = new RegExp(
  `^(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), (\\d{2})-${MONTH}-(\\d{2}) ${TIME} GMT$`
);
/** `Sun Nov  6 08:49:37 1994` — asctime, day space-padded, no zone (always UTC). */
const ASCTIME_DATE = new RegExp(`^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) ${MONTH} ([ \\d]\\d) ${TIME} (\\d{4})$`);

/**
 * Parse one of the three date formats RFC 9110 allows, as UTC.
 *
 * `Date.parse` is not a substitute. It accepts a great deal that is not an
 * HTTP date (`May 1` among them), it reads asctime as local time because that
 * form carries no zone, and its handling of RFC 850's two-digit year is
 * implementation-defined. So each form is matched explicitly and built with
 * `Date.UTC`. Returns undefined for anything else.
 */
function parseHttpDate(value: string): number | undefined {
  let day: string, month: string, year: string, hour: string, minute: string, second: string;

  const imf = IMF_FIXDATE.exec(value);
  const rfc850 = imf ? null : RFC850_DATE.exec(value);
  const asctime = imf || rfc850 ? null : ASCTIME_DATE.exec(value);

  if (imf) [, day, month, year, hour, minute, second] = imf;
  else if (rfc850) [, day, month, year, hour, minute, second] = rfc850;
  else if (asctime) [, month, day, hour, minute, second, year] = asctime;
  else return undefined;

  let fullYear = Number(year);
  if (rfc850) {
    // RFC 9110: a two-digit year more than 50 years ahead is the most recent
    // past year with those digits.
    const century = Math.floor(new Date().getUTCFullYear() / 100) * 100;
    fullYear += century;
    if (fullYear - new Date().getUTCFullYear() > 50) fullYear -= 100;
  }

  const dayNumber = Number(day.trim());
  const hours = Number(hour);
  const minutes = Number(minute);
  const seconds = Number(second);
  // Reject impossible times outright; a bad day-of-month is caught by the
  // round-trip below, which rolls 31 February over into March.
  if (hours > 23 || minutes > 59 || seconds > 60) return undefined;

  const monthIndex = MONTHS.indexOf(month);
  const timestamp = Date.UTC(fullYear, monthIndex, dayNumber, hours, minutes, Math.min(seconds, 59));
  const parsed = new Date(timestamp);
  if (parsed.getUTCMonth() !== monthIndex || parsed.getUTCDate() !== dayNumber) return undefined;
  return timestamp;
}

/** Parse `Retry-After` as delta-seconds or an HTTP date. Returns milliseconds from `now`, or undefined if invalid. */
export function parseRetryAfter(value: string | null, now = Date.now()): number | undefined {
  if (value === null) return undefined;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) {
    // A long enough run of digits overflows to Infinity, which would reach
    // callers through GalaxyApiError.retryAfterMs.
    const milliseconds = Number(trimmed) * 1000;
    return Number.isFinite(milliseconds) ? milliseconds : undefined;
  }
  const date = parseHttpDate(trimmed);
  return date === undefined ? undefined : Math.max(0, date - now);
}

/** Network errors, timeouts, 408, 429 and 5xx may succeed on a later attempt. */
function isTransient(error: unknown): boolean {
  if (error instanceof GalaxyApiError) return error.status === 408 || error.status === 429 || (error.status >= 500 && error.status <= 599);
  if (error instanceof GalaxyTransportError) return error.code === 'TIMEOUT';
  // fetch reports connection failures (reset, refused, DNS) as TypeError.
  return error instanceof TypeError;
}

/** Resolve after `ms`, or reject with the signal's reason as soon as it aborts. */
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason); return; }
    const onAbort = () => { clearTimeout(timer); reject(signal?.reason); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function delayOption(value: number | undefined, fallback: number, name: string): number {
  const delay = value ?? fallback;
  if (!Number.isSafeInteger(delay) || delay < 0 || delay > MAX_TIMER_MS) throw new TypeError(`retry.${name} must be a nonnegative 32-bit integer`);
  return delay;
}

export class HttpClient {
  private readonly baseUrl: URL;
  private readonly fetcher: typeof fetch;
  private readonly timeoutMs: number;
  private readonly apiKey?: string;
  private readonly retry: Required<RetryOptions>;

  constructor(options: GalaxyClientOptions) {
    let url: URL;
    try { url = new URL(options.baseUrl); } catch { throw new TypeError('baseUrl must be an absolute HTTP(S) URL'); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      throw new TypeError('baseUrl must use HTTP(S) without credentials, query or fragment');
    }
    url.pathname = url.pathname.replace(/\/+$/, '') + '/';
    this.baseUrl = url;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    if (!Number.isSafeInteger(this.timeoutMs) || this.timeoutMs <= 0 || this.timeoutMs > MAX_TIMER_MS) {
      throw new TypeError('timeoutMs must be a positive 32-bit integer');
    }
    if (options.apiKey !== undefined && (!options.apiKey.trim() || /[\r\n]/.test(options.apiKey))) {
      throw new TypeError('apiKey must be nonempty and contain no line breaks');
    }
    this.apiKey = options.apiKey;
    const maxRetries = options.retry?.maxRetries ?? DEFAULT_RETRY.maxRetries;
    if (!Number.isSafeInteger(maxRetries) || maxRetries < 0) throw new TypeError('retry.maxRetries must be a nonnegative integer');
    this.retry = {
      maxRetries,
      baseDelayMs: delayOption(options.retry?.baseDelayMs, DEFAULT_RETRY.baseDelayMs, 'baseDelayMs'),
      maxDelayMs: delayOption(options.retry?.maxDelayMs, DEFAULT_RETRY.maxDelayMs, 'maxDelayMs'),
    };
    const fetcher = options.fetch ?? globalThis.fetch;
    if (typeof fetcher !== 'function') throw new TypeError('A fetch implementation is required');
    this.fetcher = fetcher.bind(globalThis);
  }

  async request<T>(method: 'GET' | 'POST', path: string, query: Record<string, string | undefined> = {}, body?: unknown, options: RequestOptions = {}): Promise<T> {
    const url = new URL(`api/v1/defi/${path}`, this.baseUrl);
    for (const [key, value] of Object.entries(query)) if (value !== undefined) url.searchParams.set(key, value);
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (this.apiKey) headers['x-api-key'] = this.apiKey;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const { idempotencyKey } = options;
    if (idempotencyKey !== undefined) {
      if (!idempotencyKey.trim() || /[\r\n]/.test(idempotencyKey)) throw new TypeError('idempotencyKey must be nonempty and contain no line breaks');
      headers['Idempotency-Key'] = idempotencyKey;
    }
    const payload = body === undefined ? undefined : JSON.stringify(body);
    // A POST without an idempotency key might run twice on the server, so it is never retried.
    const retryable = method === 'GET' || idempotencyKey !== undefined;
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.attempt<T>(method, url, headers, payload, options.signal);
      } catch (error) {
        if (!retryable || attempt >= this.retry.maxRetries || options.signal?.aborted || !isTransient(error)) throw error;
        await sleep(this.retryDelay(attempt, error), options.signal);
      }
    }
  }

  /** Server `Retry-After` when given, else exponential backoff with full jitter; both capped at maxDelayMs. */
  private retryDelay(attempt: number, error: unknown): number {
    const { baseDelayMs, maxDelayMs } = this.retry;
    if (error instanceof GalaxyApiError && error.retryAfterMs !== undefined) return Math.min(error.retryAfterMs, maxDelayMs);
    return Math.floor(Math.random() * Math.min(maxDelayMs, baseDelayMs * 2 ** attempt));
  }

  /** One HTTP exchange with its own timeout. */
  private async attempt<T>(method: 'GET' | 'POST', url: URL, headers: Record<string, string>, body: string | undefined, signal?: AbortSignal): Promise<T> {
    const controller = new AbortController();
    const cancel = () => controller.abort(signal?.reason);
    if (signal?.aborted) cancel();
    else signal?.addEventListener('abort', cancel, { once: true });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, this.timeoutMs);
    try {
      controller.signal.throwIfAborted();
      const response = await this.fetcher(url.toString(), {
        method, headers: { ...headers }, body,
        signal: controller.signal, redirect: 'error', credentials: 'omit',
      });
      const retryAfterMs = response.ok ? undefined : parseRetryAfter(response.headers.get('retry-after'));
      let text: string;
      try {
        text = await response.text();
      } catch {
        // A broken body stream surfaces as TypeError, which isTransient()
        // would otherwise read as a connection failure and retry, even on a
        // 401. Carry the status so retry eligibility follows the response
        // rather than the read failure.
        if (!response.ok) {
          throw new GalaxyApiError(
            response.status,
            'HTTP_ERROR',
            `Galaxy API request failed (${response.status}); its body could not be read`,
            retryAfterMs
          );
        }
        throw new GalaxyTransportError('INVALID_RESPONSE', 'Galaxy API response body could not be read');
      }
      let data: unknown;
      try { data = JSON.parse(text); } catch {
        if (!response.ok) throw new GalaxyApiError(response.status, 'HTTP_ERROR', `Galaxy API request failed (${response.status})`, retryAfterMs);
        throw new GalaxyTransportError('INVALID_RESPONSE', 'Galaxy API returned a non-JSON response');
      }
      if (!response.ok) {
        const error = data && typeof data === 'object' && 'error' in data ? data.error : undefined;
        const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : 'HTTP_ERROR';
        const message = error && typeof error === 'object' && 'message' in error && typeof error.message === 'string' ? error.message : `Galaxy API request failed (${response.status})`;
        throw new GalaxyApiError(response.status, code, message, retryAfterMs);
      }
      return data as T;
    } catch (error) {
      if (timedOut) throw new GalaxyTransportError('TIMEOUT', 'Galaxy API request timed out');
      throw error;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
    }
  }
}
