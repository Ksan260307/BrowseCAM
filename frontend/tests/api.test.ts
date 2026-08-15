import { afterEach, describe, expect, it, vi } from 'vitest';

import { ApiRequestError, fetchConfig, fetchStats, login, logout } from '../src/lib/api';

function mockFetch(status: number, body: unknown, ok = status < 400) {
  const spy = vi.fn(async (_input: string, _init?: RequestInit) => ({
    ok,
    status,
    statusText: `status ${status}`,
    text: async () => (body === undefined ? '' : JSON.stringify(body)),
  }));
  vi.stubGlobal('fetch', spy);
  return spy;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('fetchConfig', () => {
  it('returns the parsed config', async () => {
    mockFetch(200, { maxFps: 10, authRequired: false });
    await expect(fetchConfig()).resolves.toMatchObject({ maxFps: 10 });
  });

  it('sends same-origin credentials so the session cookie travels', async () => {
    const spy = mockFetch(200, {});
    await fetchConfig();
    expect(spy.mock.calls[0][1]).toMatchObject({ credentials: 'same-origin' });
  });

  it('handles an empty body', async () => {
    mockFetch(200, undefined);
    await expect(fetchConfig()).resolves.toEqual({});
  });
});

describe('login', () => {
  it('posts the passphrase as JSON', async () => {
    const spy = mockFetch(200, { authenticated: true });
    await expect(login('sesame')).resolves.toEqual({ authenticated: true });
    const [url, init] = spy.mock.calls[0];
    expect(url).toBe('/api/auth/login');
    expect(init).toMatchObject({ method: 'POST', body: JSON.stringify({ passphrase: 'sesame' }) });
  });

  it('raises a typed error with the server code', async () => {
    mockFetch(401, { error: 'bad_passphrase', message: 'nope' });
    await expect(login('wrong')).rejects.toMatchObject({
      name: 'ApiRequestError',
      status: 401,
      code: 'bad_passphrase',
      message: 'nope',
    });
  });

  it('surfaces rate limiting distinctly', async () => {
    mockFetch(429, { error: 'rate_limited', message: 'slow down' });
    await expect(login('wrong')).rejects.toBeInstanceOf(ApiRequestError);
    try {
      mockFetch(429, { error: 'rate_limited', message: 'slow down' });
      await login('wrong');
    } catch (error) {
      expect((error as ApiRequestError).code).toBe('rate_limited');
    }
  });

  it('falls back to a generic code when the body has none', async () => {
    mockFetch(500, {});
    await expect(login('x')).rejects.toMatchObject({ code: 'http_error' });
  });
});

describe('logout and stats', () => {
  it('posts to the logout endpoint', async () => {
    const spy = mockFetch(200, { authenticated: false });
    await expect(logout()).resolves.toEqual({ authenticated: false });
    expect(spy.mock.calls[0][0]).toBe('/api/auth/logout');
  });

  it('reads the stats endpoint', async () => {
    mockFetch(200, { cameras: 2, viewers: 1 });
    await expect(fetchStats()).resolves.toMatchObject({ cameras: 2 });
  });

  it('rejects an unauthenticated stats read', async () => {
    mockFetch(401, { error: 'unauthenticated', message: 'login required' });
    await expect(fetchStats()).rejects.toMatchObject({ status: 401 });
  });
});
