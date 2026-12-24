import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { acceptMembershipReturn, beginMembership, captureAndScrubMembershipReturn, createMembershipStore, proveMembership, type MembershipReturn, type MembershipStore } from './membership';
import { createSignIn, type SignInOptions } from './sign-in';
import { PENDING_HANDOFF_KEY } from './identity-handoff';

const ORIGIN = 'https://chat.example';
const SERVICE = 'https://membership.example';
const FOUNDATION = 'https://foundation.example';
const DID = 'did:plc:abcdefghijklmnopqrstuvwx';
const JTI = 'ICEiIyQlJicoKSorLC0uLzAxMjM0NTY3ODk6Ozw9Pj8';
const CHALLENGE = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8';
const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
const credential = `${part({ alg: 'ES256' })}.${part({ sub: DID, jti: JTI })}.c2ln`;
const json = (body: unknown, status: number) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let store: MembershipStore;
beforeEach(() => { store = createMembershipStore(new IDBFactory()); });
const begin = async (handle = 'alex.example') => new URL(await beginMembership({ handle, membershipUrl: SERVICE, store })).searchParams;
const returned = (state: string): MembershipReturn => ({ kind: 'success', credential, state });

/** Answers as the control plane does, and checks the proof the way it does. */
function controlPlane(answers: { challenge?: Response; verification?: Response } = {}) {
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  const send = vi.fn(async (path: string, init: RequestInit) => {
    expect(init).toMatchObject({ method: 'POST', credentials: 'same-origin', redirect: 'error', headers: { accept: 'application/json', 'content-type': 'application/json' } });
    const body = JSON.parse(String(init.body)) as Record<string, unknown>; calls.push({ path, body });
    if (path === '/v1/identity/sessions') return json({ version: 'v1', result: 'authenticated' }, 201);
    if (path === '/v1/entitlements/challenges') return answers.challenge ?? json({ version: 'v1', challenge: CHALLENGE, expiresAt: 1 }, 201);
    const jwk = body.publicJwk as { x: string; y: string };
    expect(Object.keys(body).sort()).toEqual(['challenge', 'credential', 'idempotencyKey', 'publicJwk', 'signature', 'version']);
    expect(Object.keys(jwk).sort()).toEqual(['crv', 'kty', 'x', 'y']);
    const jkt = createHash('sha256').update(`{"crv":"P-256","kty":"EC","x":"${jwk.x}","y":"${jwk.y}"}`).digest('base64url');
    expect(calls.find(call => call.path.endsWith('challenges'))!.body).toEqual({ version: 'v1', jkt });
    const text = `dsa-signal-proof:v1\n${CHALLENGE}\n${ORIGIN}\ndsa-signal\n${DID}\n${jkt}\n${JTI}`;
    const signature = Buffer.from(String(body.signature), 'base64url'); expect(signature.length).toBe(64);
    expect(verify('sha256', Buffer.from(text), { key: createPublicKey({ key: jwk as never, format: 'jwk' }), dsaEncoding: 'ieee-p1363' }, signature)).toBe(true);
    return answers.verification ?? json({ version: 'v1', result: 'authorized' }, 200);
  });
  return { calls, fetch: send as unknown as typeof fetch };
}

describe('membership return', () => {
  const browser = (hash: string, search = '', pathname = '/') => ({ location: { pathname, search, hash }, history: { replaceState: vi.fn() }, hardNavigate: vi.fn() });
  it('takes the credential out of the address before anything else reads it', () => {
    const page = browser(`#membership=${credential}&state=${JTI}`);
    expect(captureAndScrubMembershipReturn(page)).toEqual({ kind: 'success', credential, state: JTI });
    expect(page.history.replaceState).toHaveBeenCalledWith(null, '', '/');
  });
  it('leaves the Matrix and Foundation returns alone', () => {
    for (const page of [browser('#code=x&state=y'), browser(''), browser('#membership=x', '?code=1'), browser('#membership=x', '', '/other')]) {
      expect(captureAndScrubMembershipReturn(page)).toEqual({ kind: 'none' });
      expect(page.history.replaceState).not.toHaveBeenCalled();
    }
  });
  it('scrubs and refuses a malformed return', () => {
    for (const hash of ['#membership=', '#membership=a.b.c', `#membership=a.b&state=${JTI}`, `#membership=a.b.c&state=${JTI}&extra=1`, `#membership=a.b.c&membership=a.b.c&state=${JTI}`, `#membership=${'a'.repeat(8190)}.b.c&state=${JTI}`]) {
      const page = browser(hash);
      expect(captureAndScrubMembershipReturn(page)).toEqual({ kind: 'error' });
      expect(page.history.replaceState).toHaveBeenCalled();
    }
  });
});

describe('membership credential', () => {
  it('sends only a thumbprint, a state and the handle, and keeps a key that cannot be exported', async () => {
    const params = await begin();
    expect([...params.keys()]).toEqual(['jkt', 'state', 'handle']);
    const pending = (await store.take())!;
    expect(pending.privateKey.extractable).toBe(false);
    expect([params.get('jkt'), params.get('state')]).toEqual([pending.jkt, pending.state]);
    await expect(beginMembership({ handle: 'a.b', membershipUrl: 'http://membership.example', store })).rejects.toThrow('Membership could not be confirmed');
  });
  it('accepts a return only for the state of this browser, once, and within 15 minutes', async () => {
    const state = (await begin()).get('state')!;
    expect(await acceptMembershipReturn({ callback: returned(JTI), store })).toBeUndefined();
    expect(await acceptMembershipReturn({ callback: returned(state), store })).toBeUndefined();
    const late = (await begin()).get('state')!;
    expect(await acceptMembershipReturn({ callback: returned(late), store, now: () => Date.now() + 16 * 60_000 })).toBeUndefined();
    const good = (await begin()).get('state')!;
    expect(await acceptMembershipReturn({ callback: returned(good), store })).toBe('alex.example');
  });
  it('proves the credential with the signature the control plane checks, and uses it once', async () => {
    await acceptMembershipReturn({ callback: returned((await begin()).get('state')!), store });
    const server = controlPlane();
    expect(await proveMembership({ store, origin: ORIGIN, fetch: server.fetch })).toBe(true);
    expect(server.calls.map(call => call.path)).toEqual(['/v1/entitlements/challenges', '/v1/entitlements/verifications']);
    expect(await proveMembership({ store, origin: ORIGIN, fetch: server.fetch })).toBe(false);
  });
  it('fails on every other answer', async () => {
    for (const answers of [{ challenge: json({ version: 'v1', result: 'rejected', error: 'unavailable' }, 503) }, { challenge: json({ version: 'v1', challenge: 'short' }, 201) }, { verification: json({ version: 'v1', result: 'rejected', error: 'rejected' }, 401) }, { verification: json({ version: 'v1', result: 'other' }, 200) }]) {
      await acceptMembershipReturn({ callback: returned((await begin()).get('state')!), store });
      expect(await proveMembership({ store, origin: ORIGIN, fetch: controlPlane(answers).fetch })).toBe(false);
      expect(await store.take()).toBeUndefined();
    }
  });
  it('forgets an abandoned key after 15 minutes', async () => {
    await begin(); await store.expire(Date.now() - 1000); expect(await store.take()).toBeDefined();
    await begin(); await store.expire(Date.now() + 1000); expect(await store.take()).toBeUndefined();
  });
});

describe('sign-in order', () => {
  const session = new Map<string, string>();
  const storage = { getItem: (key: string) => session.get(key) ?? null, setItem: (key: string, value: string) => void session.set(key, value), removeItem: (key: string) => void session.delete(key) };
  let visited: string[];
  beforeEach(() => { session.clear(); visited = []; });
  const load = (change: Partial<SignInOptions> = {}) => createSignIn({ origin: ORIGIN, foundationBaseUrl: FOUNDATION, membershipUrl: SERVICE, storage, store, fetch: controlPlane().fetch, navigate: url => visited.push(url), identityReturn: { kind: 'none' }, membershipReturn: { kind: 'none' }, ...change });
  const pendingState = () => (JSON.parse(session.get(PENDING_HANDOFF_KEY)!) as { state: string }).state;

  it('goes to the membership service, then the Foundation, then proves the membership', async () => {
    const first = load();
    expect(await first.outcome).toBe('none');
    await first.start('alex.example');
    expect(visited[0]).toMatch(/^https:\/\/membership\.example\/start\?jkt=/);
    const second = load({ membershipReturn: returned(new URL(visited[0]!).searchParams.get('state')!) });
    await vi.waitFor(() => expect(visited).toHaveLength(2));
    expect(new URL(visited[1]!).origin).toBe(FOUNDATION);
    expect(new URL(visited[1]!).searchParams.get('handle')).toBe('alex.example');
    expect(await Promise.race([second.outcome, Promise.resolve('leaving')])).toBe('leaving');
    const server = controlPlane();
    expect(await load({ identityReturn: { kind: 'success', code: CHALLENGE, state: pendingState() }, fetch: server.fetch }).outcome).toBe('authenticated');
    expect(server.calls.map(call => call.path)).toEqual(['/v1/identity/sessions', '/v1/entitlements/challenges', '/v1/entitlements/verifications']);
  });
  it('does not authenticate a person who has no credential', async () => {
    const port = load({ membershipUrl: undefined }); await port.start('alex.example');
    expect(await load({ identityReturn: { kind: 'success', code: CHALLENGE, state: pendingState() } }).outcome).toBe('failed');
  });
  it('fails on a return that this browser did not ask for', async () => {
    expect(await load({ membershipReturn: returned(JTI) }).outcome).toBe('failed');
    expect(await load({ membershipReturn: { kind: 'error' } }).outcome).toBe('failed');
    expect(visited).toEqual([]);
  });
  it('signs in at the Foundation only when no membership service is configured', async () => {
    const port = load({ membershipUrl: undefined }); await port.start('alex.example');
    expect(new URL(visited[0]!).origin).toBe(FOUNDATION);
    expect(await load({ membershipUrl: undefined, identityReturn: { kind: 'success', code: CHALLENGE, state: pendingState() } }).outcome).toBe('authenticated');
  });
});
