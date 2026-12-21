import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { beginIdentitySignIn, captureAndScrubIdentityReturn, completeIdentityReturn, IDENTITY_SESSIONS_PATH, IdentitySignInError, PENDING_HANDOFF_KEY, type HandoffStorage, type IdentityReturn } from './identity-handoff';

const origin = 'https://chat.example';
const foundation = 'https://foundation.example';
const code = 'c'.repeat(43);
const state = 's'.repeat(22);
const verifier = 'v'.repeat(43);
const authenticated = () => new Response(JSON.stringify({ version: 'v1', result: 'authenticated' }), { status: 201, headers: { 'content-type': 'application/json' } });
const rejected = (status: number, error: string) => new Response(JSON.stringify({ version: 'v1', result: 'rejected', error }), { status, headers: { 'content-type': 'application/json' } });

const memoryStorage = (): HandoffStorage & { values: Map<string, string> } => {
  const values = new Map<string, string>();
  return { values, getItem: key => values.get(key) ?? null, setItem: (key, value) => { values.set(key, String(value)); }, removeItem: key => { values.delete(key); } };
};
const pending = (storage: HandoffStorage, value: unknown = { state, verifier }) => storage.setItem(PENDING_HANDOFF_KEY, JSON.stringify(value));
const browser = (pathname: string, search: string, hash: string) => {
  const calls: string[] = [];
  return { calls, value: { location: { pathname, search, hash }, history: { replaceState: (_: unknown, __: string, url?: string | URL | null) => { calls.push(String(url)); } }, hardNavigate: (url: string) => { calls.push(`nav:${url}`); } } };
};

const consoleSpies: ReturnType<typeof vi.spyOn>[] = [];
beforeEach(() => { for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) consoleSpies.push(vi.spyOn(console, method)); });
afterEach(() => {
  // Nothing in this flow may log; any console call could carry a code, verifier, or session value.
  for (const spy of consoleSpies.splice(0)) { expect(spy).not.toHaveBeenCalled(); spy.mockRestore(); }
});

describe('identity return capture', () => {
  it('scrubs a Foundation return before parsing it', () => {
    const b = browser('/', `?code=${code}&state=${state}`, '');
    expect(captureAndScrubIdentityReturn(b.value)).toEqual({ kind: 'success', code, state });
    expect(b.calls).toEqual(['/']);
  });
  it('leaves Matrix fragment callbacks and plain loads to the Matrix preflight', () => {
    for (const [path, query, hash] of [['/', '', ''], ['/', '', `#code=c&state=${'s'.repeat(43)}`], ['/other', `?code=${code}&state=${state}`, ''], ['/', `?code=${code}&state=${state}`, '#x']] as const) {
      const b = browser(path, query, hash);
      expect(captureAndScrubIdentityReturn(b.value)).toEqual({ kind: 'none' });
      expect(b.calls).toEqual([]);
    }
  });
  it('turns errors, duplicates, unknown keys, and malformed values into a scrubbed error', () => {
    for (const query of ['?error=access_denied&state=' + state, `?code=${code}&code=${code}&state=${state}`, `?code=${code}&state=${state}&x=1`, `?code=short&state=${state}`, `?code=${code}&state=short`, `?state=${state}`]) {
      const b = browser('/', query, '');
      expect(captureAndScrubIdentityReturn(b.value)).toEqual({ kind: 'error' });
      expect(b.calls).toEqual(['/']);
    }
  });
  it('hard-navigates and aborts if scrubbing fails', () => {
    const b = browser('/', `?code=${code}&state=${state}`, '');
    b.value.history.replaceState = () => { throw new Error('no'); };
    expect(() => captureAndScrubIdentityReturn(b.value)).toThrow(IdentitySignInError);
    expect(b.calls).toEqual(['nav:/']);
  });
});

describe('beginIdentitySignIn', () => {
  it('stores only the state and verifier in tab storage and returns the Foundation URL', async () => {
    const storage = memoryStorage();
    const destination = new URL(await beginIdentitySignIn({ handle: ' alice.example ', origin, foundationBaseUrl: foundation, storage }));
    const stored = JSON.parse(storage.values.get(PENDING_HANDOFF_KEY)!);
    expect([...storage.values.keys()]).toEqual([PENDING_HANDOFF_KEY]);
    expect(Object.keys(stored).sort()).toEqual(['state', 'verifier']);
    expect(`${destination.origin}${destination.pathname}`).toBe(`${foundation}/oauth/identity/v1/authorize`);
    expect(destination.searchParams.get('handle')).toBe('alice.example');
    expect(destination.searchParams.get('audience')).toBe(origin);
    expect(destination.searchParams.get('return_uri')).toBe(`${origin}/`);
    expect(destination.searchParams.get('state')).toBe(stored.state);
    const challenge = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(stored.verifier))))).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
    expect(destination.searchParams.get('code_challenge')).toBe(challenge);
    expect(destination.searchParams.has('verifier')).toBe(false);
  });
  it('fails coarsely and stores nothing without a handle, configuration, or storage', async () => {
    for (const options of [{ handle: '  ', foundationBaseUrl: foundation }, { handle: 'alice', foundationBaseUrl: undefined }, { handle: 'alice', foundationBaseUrl: 'http://foundation.example' }, { handle: 'alice', foundationBaseUrl: 'not a url' }]) {
      const storage = memoryStorage();
      await expect(beginIdentitySignIn({ ...options, origin, storage })).rejects.toBeInstanceOf(IdentitySignInError);
      expect(storage.values.size).toBe(0);
    }
    await expect(beginIdentitySignIn({ handle: 'alice', origin, foundationBaseUrl: foundation, storage: undefined })).rejects.toBeInstanceOf(IdentitySignInError);
  });
});

describe('completeIdentityReturn', () => {
  const success: IdentityReturn = { kind: 'success', code, state };

  it('posts the exact v1 body and reports authenticated', async () => {
    const storage = memoryStorage(); pending(storage);
    const fetch = vi.fn(async () => authenticated());
    await expect(completeIdentityReturn({ callback: success, storage, origin, fetch })).resolves.toBe('authenticated');
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(IDENTITY_SESSIONS_PATH);
    expect(init).toEqual({ method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' }, body: `{"version":"v1","code":"${code}","verifier":"${verifier}","audience":"${origin}"}`, credentials: 'same-origin', redirect: 'error', cache: 'no-store' });
    expect(storage.values.size).toBe(0);
  });
  it('rejects a state mismatch without calling the server', async () => {
    const storage = memoryStorage(); pending(storage);
    const fetch = vi.fn(async () => authenticated());
    await expect(completeIdentityReturn({ callback: { kind: 'success', code, state: 't'.repeat(22) }, storage, origin, fetch })).resolves.toBe('failed');
    expect(fetch).not.toHaveBeenCalled();
    expect(storage.values.size).toBe(0);
  });
  it('reports a rejected or unavailable exchange as failed and still clears the handoff', async () => {
    for (const response of [() => rejected(401, 'rejected'), () => rejected(503, 'unavailable'), () => rejected(400, 'invalid_request'), () => new Response('{"version":"v1","result":"authenticated","extra":1}', { status: 201 }), () => new Response('not json', { status: 201 })]) {
      const storage = memoryStorage(); pending(storage);
      const fetch = vi.fn(async () => response());
      await expect(completeIdentityReturn({ callback: success, storage, origin, fetch })).resolves.toBe('failed');
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(storage.values.size).toBe(0);
    }
    const storage = memoryStorage(); pending(storage);
    await expect(completeIdentityReturn({ callback: success, storage, origin, fetch: vi.fn(async () => { throw new TypeError('network'); }) })).resolves.toBe('failed');
    expect(storage.values.size).toBe(0);
  });
  it('fails without a stored handoff, with a malformed one, or on a Foundation error return', async () => {
    for (const setup of [() => undefined, (s: HandoffStorage) => s.setItem(PENDING_HANDOFF_KEY, 'not json'), (s: HandoffStorage) => pending(s, { state, verifier, extra: 1 }), (s: HandoffStorage) => pending(s, { state, verifier: 'short' })]) {
      const storage = memoryStorage(); setup(storage);
      const fetch = vi.fn(async () => authenticated());
      await expect(completeIdentityReturn({ callback: success, storage, origin, fetch })).resolves.toBe('failed');
      expect(fetch).not.toHaveBeenCalled();
      expect(storage.values.size).toBe(0);
    }
    const storage = memoryStorage(); pending(storage); const fetch = vi.fn(async () => authenticated());
    await expect(completeIdentityReturn({ callback: { kind: 'error' }, storage, origin, fetch })).resolves.toBe('failed');
    expect(fetch).not.toHaveBeenCalled();
    expect(storage.values.size).toBe(0);
  });
  it('discards an abandoned handoff on a load without a return', async () => {
    const storage = memoryStorage(); pending(storage); const fetch = vi.fn(async () => authenticated());
    await expect(completeIdentityReturn({ callback: { kind: 'none' }, storage, origin, fetch })).resolves.toBe('none');
    expect(fetch).not.toHaveBeenCalled();
    expect(storage.values.size).toBe(0);
  });
});
