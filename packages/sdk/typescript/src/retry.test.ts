import { GalaxyClient, GalaxyApiError } from './index';
import { parseRetryAfter } from './http';
import type { GalaxyClientOptions } from './types';

const address = `G${'A'.repeat(55)}`;
const quote = { assetIn: 'XLM', assetOut: 'USDC:GISSUER', amountIn: '1' };
const supply = { asset: 'XLM', amount: '1', signerPublicKey: address };
const transaction = { hash: 'unsigned-xdr', status: 'pending', ledger: 0, createdAt: '2026-01-01T00:00:00.000Z', metadata: {} };
const json = (body: unknown, init?: ResponseInit) => new Response(JSON.stringify(body), init);
const failure = (status: number, headers?: Record<string, string>) => json({ error: { code: `E${status}`, message: `failed ${status}` } }, { status, headers });

function setup(extra: Partial<GalaxyClientOptions> = {}) {
  const fetcher = jest.fn();
  const client = new GalaxyClient({ baseUrl: 'https://example.test', fetch: fetcher, ...extra });
  return { client, fetcher };
}

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('parseRetryAfter', () => {
  const now = Date.parse('2026-01-01T00:00:00Z');
  test('accepts delta-seconds and HTTP dates', () => {
    expect(parseRetryAfter('120', now)).toBe(120_000);
    expect(parseRetryAfter(' 0 ', now)).toBe(0);
    expect(parseRetryAfter('Thu, 01 Jan 2026 00:00:30 GMT', now)).toBe(30_000);
    expect(parseRetryAfter('Wed, 31 Dec 2025 23:59:00 GMT', now)).toBe(0);
  });
  test.each([null, '', '-1', '1.5', 'soon', 'Mon, 99 Foo 2026'])('ignores %j', value => {
    expect(parseRetryAfter(value, now)).toBeUndefined();
  });

  test('rejects a digit run that overflows to Infinity', () => {
    // Number('1'.repeat(309)) is Infinity, and retryAfterMs reaches callers.
    expect(parseRetryAfter('1'.repeat(309), now)).toBeUndefined();
    // Finite, but finite * 1000 is not.
    expect(parseRetryAfter(`1${'0'.repeat(306)}`, now)).toBeUndefined();
    expect(parseRetryAfter('9'.repeat(15), now)).toBe(Number('9'.repeat(15)) * 1000);
  });

  test.each([
    'May 1',
    'Thu, 01 Jan 2026',
    '2026-01-01T00:00:30Z',
    'January 1, 2026 00:00:30 GMT',
    'Thu, 01 Jan 2026 00:00:30',
    'Xyz, 01 Jan 2026 00:00:30 GMT',
    'Thu, 32 Jan 2026 00:00:30 GMT',
    'Thu, 30 Feb 2026 00:00:30 GMT',
    'Thu, 01 Jan 2026 25:00:30 GMT',
  ])('rejects %j, which is not an HTTP date', value => {
    // Date.parse accepts several of these; RFC 9110 does not.
    expect(parseRetryAfter(value, now)).toBeUndefined();
  });

  test('accepts all three RFC 9110 date formats as UTC', () => {
    expect(parseRetryAfter('Thu, 01 Jan 2026 00:00:30 GMT', now)).toBe(30_000);
    expect(parseRetryAfter('Thursday, 01-Jan-26 00:00:30 GMT', now)).toBe(30_000);
    // asctime carries no zone, so it must still be read as UTC.
    expect(parseRetryAfter('Thu Jan  1 00:00:30 2026', now)).toBe(30_000);
  });
});

describe('HttpClient retries', () => {
  test('GET succeeds after a 503 and a network error, with exponential full-jitter backoff', async () => {
    jest.useFakeTimers();
    jest.spyOn(Math, 'random').mockReturnValue(0.5);
    const { client, fetcher } = setup({ retry: { baseDelayMs: 100 } });
    fetcher
      .mockResolvedValueOnce(failure(503))
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(json({ amountOut: '2' }));
    const pending = client.defi.soroswap.getQuote(quote);
    await jest.advanceTimersByTimeAsync(49);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1); // 0.5 * 100 * 2^0
    expect(fetcher).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(99);
    expect(fetcher).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(1); // 0.5 * 100 * 2^1
    await expect(pending).resolves.toEqual({ amountOut: '2' });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  test('backoff never exceeds maxDelayMs', async () => {
    jest.useFakeTimers();
    jest.spyOn(Math, 'random').mockReturnValue(0.99);
    const { client, fetcher } = setup({ retry: { maxRetries: 1, baseDelayMs: 10_000, maxDelayMs: 200 } });
    fetcher.mockResolvedValueOnce(failure(500)).mockResolvedValueOnce(json({ ok: true }));
    const pending = client.defi.soroswap.getQuote(quote);
    await jest.advanceTimersByTimeAsync(198); // floor(0.99 * 200)
    await expect(pending).resolves.toEqual({ ok: true });
  });

  test('defaults to two retries and then throws the last error', async () => {
    jest.spyOn(Math, 'random').mockReturnValue(0);
    const { client, fetcher } = setup();
    fetcher.mockImplementation(async () => failure(502));
    await expect(client.defi.soroswap.getQuote(quote)).rejects.toMatchObject({ name: 'GalaxyApiError', status: 502, code: 'E502' });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  test('gives up after a custom maxRetries', async () => {
    const { client, fetcher } = setup({ retry: { maxRetries: 4, baseDelayMs: 0 } });
    fetcher.mockImplementation(async () => { throw new TypeError('fetch failed'); });
    await expect(client.defi.aggregator.getQuote(quote)).rejects.toThrow('fetch failed');
    expect(fetcher).toHaveBeenCalledTimes(5);
  });

  test.each([408, 429, 500, 504])('retries GET on HTTP %d', async status => {
    const { client, fetcher } = setup({ retry: { baseDelayMs: 0 } });
    fetcher.mockResolvedValueOnce(failure(status)).mockResolvedValueOnce(json({ ok: true }));
    await expect(client.defi.soroswap.getQuote(quote)).resolves.toEqual({ ok: true });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  test.each([400, 401, 403, 404, 409, 422])('does not retry HTTP %d', async status => {
    const { client, fetcher } = setup({ retry: { baseDelayMs: 0 } });
    fetcher.mockImplementation(async () => failure(status));
    await expect(client.defi.soroswap.getQuote(quote)).rejects.toMatchObject({ status });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  test('retries a timed-out GET with a fresh timeout per attempt', async () => {
    const { client, fetcher } = setup({ timeoutMs: 5, retry: { baseDelayMs: 0 } });
    fetcher
      .mockImplementationOnce((_url, { signal }) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason))))
      .mockResolvedValueOnce(json({ ok: true }));
    await expect(client.defi.soroswap.getQuote(quote)).resolves.toEqual({ ok: true });
    expect(fetcher.mock.calls[0][1].signal.aborted).toBe(true);
    expect(fetcher.mock.calls[1][1].signal.aborted).toBe(false);
  });

  test.each([
    ['delta-seconds', '2', 2_000],
    ['an HTTP date', 'Thu, 01 Jan 2026 00:00:03 GMT', 3_000],
  ])('waits for Retry-After given as %s instead of the backoff', async (_kind, header, wait) => {
    jest.useFakeTimers({ now: Date.parse('2026-01-01T00:00:00Z') });
    jest.spyOn(Math, 'random').mockReturnValue(0);
    const { client, fetcher } = setup();
    fetcher.mockResolvedValueOnce(failure(429, { 'Retry-After': header })).mockResolvedValueOnce(json({ ok: true }));
    const pending = client.defi.soroswap.getQuote(quote);
    await jest.advanceTimersByTimeAsync(wait - 1);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toEqual({ ok: true });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  test('caps Retry-After at maxDelayMs and exposes it on the final error', async () => {
    jest.useFakeTimers();
    const { client, fetcher } = setup({ retry: { maxRetries: 1, maxDelayMs: 1_000 } });
    fetcher.mockImplementation(async () => failure(503, { 'Retry-After': '3600' }));
    const pending = client.defi.soroswap.getQuote(quote);
    const assertion = expect(pending).rejects.toMatchObject({ status: 503, retryAfterMs: 3_600_000 });
    await jest.advanceTimersByTimeAsync(999);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    await assertion;
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  test('does not retry a 401 whose body cannot be read', async () => {
    const { client, fetcher } = setup({ retry: { baseDelayMs: 0 } });
    // A broken body stream rejects with TypeError, which would otherwise be
    // classified as a connection failure and retried.
    fetcher.mockImplementation(async () => {
      const response = failure(401);
      jest.spyOn(response, 'text').mockRejectedValue(new TypeError('network error'));
      return response;
    });
    await expect(client.defi.soroswap.getQuote(quote)).rejects.toMatchObject({ status: 401 });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  test('still retries a 503 whose body cannot be read', async () => {
    const { client, fetcher } = setup({ retry: { maxRetries: 1, baseDelayMs: 0 } });
    fetcher
      .mockImplementationOnce(async () => {
        const response = failure(503);
        jest.spyOn(response, 'text').mockRejectedValue(new TypeError('network error'));
        return response;
      })
      .mockImplementationOnce(async () => json({ ok: true }));
    await expect(client.defi.soroswap.getQuote(quote)).resolves.toMatchObject({ ok: true });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  test('never retries a POST without an idempotencyKey', async () => {
    const { client, fetcher } = setup({ retry: { baseDelayMs: 0 } });
    fetcher.mockImplementationOnce(async () => failure(503));
    await expect(client.defi.blend.supply(supply)).rejects.toBeInstanceOf(GalaxyApiError);
    fetcher.mockImplementationOnce(async () => { throw new TypeError('socket hang up'); });
    await expect(client.defi.soroswap.swap({ ...quote, minAmountOut: '0.9', signerPublicKey: address })).rejects.toThrow('socket hang up');
    expect(fetcher).toHaveBeenCalledTimes(2);
    for (const [, request] of fetcher.mock.calls) expect(request.headers['Idempotency-Key']).toBeUndefined();
  });

  test('retries a POST with an idempotencyKey, resending the same key and body', async () => {
    const { client, fetcher } = setup({ retry: { baseDelayMs: 0 } });
    fetcher
      .mockResolvedValueOnce(failure(503))
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(json(transaction));
    await expect(client.defi.blend.supply(supply, { idempotencyKey: 'supply-7f3a' })).resolves.toEqual(transaction);
    expect(fetcher).toHaveBeenCalledTimes(3);
    for (const [, request] of fetcher.mock.calls) {
      expect(request.method).toBe('POST');
      expect(request.headers['Idempotency-Key']).toBe('supply-7f3a');
      expect(JSON.parse(request.body)).toEqual(supply);
    }
  });

  test('rejects an invalid idempotencyKey before any HTTP call', async () => {
    const { client, fetcher } = setup();
    for (const idempotencyKey of ['', '  ', 'a\r\nInjected: header']) {
      await expect(client.defi.blend.supply(supply, { idempotencyKey })).rejects.toThrow(TypeError);
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  test('a caller abort during backoff rejects at once and stops retrying', async () => {
    jest.useFakeTimers();
    jest.spyOn(Math, 'random').mockReturnValue(0.5);
    const { client, fetcher } = setup({ retry: { baseDelayMs: 1_000 } });
    fetcher.mockImplementation(async () => failure(503));
    const controller = new AbortController();
    const pending = client.defi.soroswap.getQuote(quote, { signal: controller.signal });
    const assertion = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    await jest.advanceTimersByTimeAsync(100);
    expect(fetcher).toHaveBeenCalledTimes(1);
    controller.abort();
    await assertion;
    expect(jest.getTimerCount()).toBe(0);
    await jest.advanceTimersByTimeAsync(10_000);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  test('a caller abort during the request is not retried', async () => {
    const { client, fetcher } = setup({ retry: { baseDelayMs: 0 } });
    const controller = new AbortController();
    fetcher.mockImplementation((_url, { signal }) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason))));
    const pending = client.defi.soroswap.getQuote(quote, { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
