/**
 * Fetches a membership credential from the organization's membership service and proves it to the
 * control plane (identity-and-entitlement contract, "Credential delivery").
 *
 * The browser key is created here and cannot be exported. The key, the state and the credential stay
 * in this browser's IndexedDB only until the proof, or for 15 minutes. None of them is logged.
 */
import type { IdentityBrowser } from './identity-handoff';

const DATABASE = 'dsa-signal-membership';
export const MAX_AGE_MS = 15 * 60_000;
const B64_32 = /^[A-Za-z0-9_-]{43}$/;
const CREDENTIAL = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const encoder = new TextEncoder();

export class MembershipError extends Error { public constructor() { super('Membership could not be confirmed'); this.name = 'MembershipError'; } }
export type MembershipReturn = { kind: 'success'; credential: string; state: string } | { kind: 'error' } | { kind: 'none' };
type HolderJwk = { kty: 'EC'; crv: 'P-256'; x: string; y: string };
export interface PendingMembership { privateKey: CryptoKey; publicJwk: HolderJwk; jkt: string; state: string; handle: string; createdAt: number; credential?: string }
export interface MembershipStore { put(value: PendingMembership): Promise<void>; /** Reads and always removes the record. */ take(): Promise<PendingMembership | undefined>; /** Removes the record if it was created before this time. */ expire(before: number): Promise<void> }

/** The service returns to `/#membership=…&state=…`. This runs before the Matrix preflight, which also reads the fragment. */
export function captureAndScrubMembershipReturn(browser: IdentityBrowser): MembershipReturn {
  const { pathname, search, hash } = browser.location;
  if (pathname !== '/' || search !== '' || !hash.startsWith('#membership=')) return { kind: 'none' };
  try { browser.history.replaceState(null, '', '/'); } catch { try { browser.hardNavigate('/'); } catch { /* best effort */ } throw new MembershipError(); }
  const params = new URLSearchParams(hash.slice(1));
  const credential = params.get('membership'); const state = params.get('state');
  if ([...params.keys()].join() !== 'membership,state' || !credential || credential.length > 8192 || !CREDENTIAL.test(credential) || !state || !B64_32.test(state)) return { kind: 'error' };
  return { kind: 'success', credential, state };
}

let captured: MembershipReturn | undefined;
/** Called only by main before importing application code. */
export function captureInstalledMembershipReturn(browser: IdentityBrowser): void { if (captured !== undefined) throw new MembershipError(); captured = captureAndScrubMembershipReturn(browser); }
/** Transfers the preflight result exactly once. */
export function takeCapturedMembershipReturn(): MembershipReturn { const value = captured ?? { kind: 'none' }; captured = { kind: 'none' }; return value; }

const base64Url = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const random32 = (): string => base64Url(crypto.getRandomValues(new Uint8Array(32)));

/** Creates a new browser key and returns the membership service's address to navigate to. */
export async function beginMembership(options: { handle: string; membershipUrl: string; store: MembershipStore; now?: () => number }): Promise<string> {
  try {
    const service = new URL(options.membershipUrl);
    if (service.protocol !== 'https:' || service.origin !== options.membershipUrl) throw new MembershipError();
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
    const { x, y } = await crypto.subtle.exportKey('jwk', pair.publicKey);
    if (!x || !y || !B64_32.test(x) || !B64_32.test(y)) throw new MembershipError();
    const jkt = base64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(`{"crv":"P-256","kty":"EC","x":"${x}","y":"${y}"}`))));
    const state = random32();
    await options.store.put({ privateKey: pair.privateKey, publicJwk: { kty: 'EC', crv: 'P-256', x, y }, jkt, state, handle: options.handle, createdAt: (options.now ?? Date.now)() });
    const start = new URL('/start', service);
    start.search = new URLSearchParams({ jkt, state, handle: options.handle }).toString();
    return start.toString();
  } catch { throw new MembershipError(); }
}

/** Keeps a returned credential for the proof and gives back the handle, so that the person types it once. */
export async function acceptMembershipReturn(options: { callback: MembershipReturn; store: MembershipStore; now?: () => number }): Promise<string | undefined> {
  try {
    const pending = await options.store.take(); const { callback } = options;
    if (callback.kind !== 'success' || !pending || callback.state !== pending.state || (options.now ?? Date.now)() - pending.createdAt > MAX_AGE_MS) return undefined;
    await options.store.put({ ...pending, credential: callback.credential });
    return pending.handle;
  } catch { return undefined; }
}

async function post(send: typeof fetch, path: string, body: object, status: number): Promise<Record<string, unknown>> {
  const response = await send(path, { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify(body), credentials: 'same-origin', redirect: 'error', cache: 'no-store' });
  const value: unknown = response.status === status ? await response.json() : undefined;
  if (!value || typeof value !== 'object' || (value as Record<string, unknown>).version !== 'v1') throw new MembershipError();
  return value as Record<string, unknown>;
}

/**
 * Proves the credential and the possession of its key, in the identity session that this page load
 * has just created. The key and the credential are removed first, so each is used at most once.
 */
export async function proveMembership(options: { store: MembershipStore; origin: string; fetch: typeof fetch }): Promise<boolean> {
  try {
    const pending = await options.store.take();
    if (!pending?.credential) return false;
    const { credential, jkt, privateKey, publicJwk } = pending;
    const claims = JSON.parse(atob(credential.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/'))) as { sub?: unknown; jti?: unknown };
    if (typeof claims.sub !== 'string' || typeof claims.jti !== 'string') return false;
    const { challenge } = await post(options.fetch, '/v1/entitlements/challenges', { version: 'v1', jkt }, 201);
    if (typeof challenge !== 'string' || !B64_32.test(challenge)) return false;
    const transcript = ['dsa-signal-proof:v1', challenge, options.origin, 'dsa-signal', claims.sub, jkt, claims.jti].join('\n');
    const signature = base64Url(new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, encoder.encode(transcript))));
    const { result } = await post(options.fetch, '/v1/entitlements/verifications', { version: 'v1', credential, publicJwk, challenge, signature, idempotencyKey: random32() }, 200);
    return result === 'authorized';
  } catch { return false; }
}

const settled = <T>(request: IDBRequest<T>): Promise<T> => new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(new MembershipError()); });

/** IndexedDB can hold a key that cannot be exported; sessionStorage cannot. */
export function createMembershipStore(factory: IDBFactory = globalThis.indexedDB): MembershipStore {
  const run = async <T>(work: (store: IDBObjectStore) => Promise<T>): Promise<T> => {
    const open = factory.open(DATABASE, 1);
    open.onupgradeneeded = () => { open.result.createObjectStore('pending'); };
    const database = await settled(open);
    try {
      const transaction = database.transaction('pending', 'readwrite');
      const done = new Promise<void>((resolve, reject) => { transaction.oncomplete = () => resolve(); transaction.onabort = transaction.onerror = () => reject(new MembershipError()); });
      const value = await work(transaction.objectStore('pending'));
      await done;
      return value;
    } finally { database.close(); }
  };
  return {
    put: value => run(async store => { await settled(store.put(value, 'pending')); }),
    expire: before => run(async store => { const value = await settled(store.get('pending') as IDBRequest<PendingMembership | undefined>); if (value && value.createdAt < before) await settled(store.delete('pending')); }),
    take: () => run(async store => { const value = await settled(store.get('pending') as IDBRequest<PendingMembership | undefined>); await settled(store.delete('pending')); return value; }),
  };
}
