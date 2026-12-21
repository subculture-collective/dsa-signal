/**
 * Foundation identity handoff that establishes the control-plane identity
 * session (identity-and-entitlement contract, HTTP profile v1).
 *
 * The PKCE verifier and state live only in this tab's sessionStorage, and only
 * between the redirect to Foundation and the return. They are removed before
 * the exchange request is sent. No code, verifier, state, DID, or session value
 * is logged; failures are reported only as a coarse outcome.
 */
import { FoundationClient } from '@dsaslate/foundation-client';

export const IDENTITY_SESSIONS_PATH = '/v1/identity/sessions';
export const PENDING_HANDOFF_KEY = 'dsa-signal:identity-handoff:v1';
const RETURN_KEYS = new Set(['code', 'state', 'error']);
const CODE = /^[A-Za-z0-9_-]{43}$/;
const STATE = /^[A-Za-z0-9_-]{22}$/;
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;

export type IdentityReturn = { kind: 'success'; code: string; state: string } | { kind: 'error' } | { kind: 'none' };
export type IdentityOutcome = 'none' | 'authenticated' | 'failed';
export type HandoffStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export interface IdentityBrowser { location: { pathname: string; search: string; hash: string }; history: { replaceState(data: unknown, title: string, url?: string | URL | null): void }; hardNavigate(url: string): void; }
export class IdentitySignInError extends Error { public constructor() { super('Identity sign-in failed'); this.name = 'IdentitySignInError'; } }

/**
 * Foundation returns to `/?code=…&state=…`. Matrix OAuth returns in the
 * fragment, so a query string on `/` without a fragment is always ours. The URL
 * is scrubbed before anything else reads it; other URLs are left untouched for
 * the Matrix callback preflight.
 */
export function captureAndScrubIdentityReturn(browser: IdentityBrowser): IdentityReturn {
  const { pathname, search, hash } = browser.location;
  if (pathname !== '/' || search.length === 0 || hash.length > 0) return { kind: 'none' };
  try { browser.history.replaceState(null, '', '/'); } catch { try { browser.hardNavigate('/'); } catch { /* best effort */ } throw new IdentitySignInError(); }
  const params = new URLSearchParams(search); const keys = [...params.keys()];
  if (keys.some(key => !RETURN_KEYS.has(key)) || new Set(keys).size !== keys.length) return { kind: 'error' };
  const code = params.get('code'); const state = params.get('state');
  if (params.has('error') || code === null || state === null || !CODE.test(code) || !STATE.test(state)) return { kind: 'error' };
  return { kind: 'success', code, state };
}

let captured: IdentityReturn | undefined;
/** Called only by main before importing application code. */
export function captureInstalledIdentityReturn(browser: IdentityBrowser): void { if (captured !== undefined) throw new IdentitySignInError(); captured = captureAndScrubIdentityReturn(browser); }
/** Transfers the preflight result exactly once. */
export function takeCapturedIdentityReturn(): IdentityReturn { const value = captured ?? { kind: 'none' }; captured = { kind: 'none' }; return value; }

export interface BeginIdentitySignInOptions { handle: string; origin: string; foundationBaseUrl: string | undefined; storage: HandoffStorage | undefined; }
/** Starts the handoff and returns the Foundation authorization URL to navigate to. */
export async function beginIdentitySignIn(options: BeginIdentitySignInOptions): Promise<string> {
  try {
    if (!options.storage || !options.foundationBaseUrl || new URL(options.foundationBaseUrl).protocol !== 'https:') throw new IdentitySignInError();
    const client = new FoundationClient(options.foundationBaseUrl);
    const handoff = await client.beginIdentityHandoff({ handle: options.handle, audience: options.origin, returnUri: `${options.origin}/` });
    if (!STATE.test(handoff.state) || !VERIFIER.test(handoff.verifier)) throw new IdentitySignInError();
    options.storage.setItem(PENDING_HANDOFF_KEY, JSON.stringify({ state: handoff.state, verifier: handoff.verifier }));
    return handoff.authorizationUrl.toString();
  } catch { throw new IdentitySignInError(); }
}

/** Reads and always removes the pending handoff; a later read finds nothing. */
function takePendingHandoff(storage: HandoffStorage | undefined): { state: string; verifier: string } | undefined {
  if (!storage) return undefined;
  let raw: string | null = null;
  try { raw = storage.getItem(PENDING_HANDOFF_KEY); } catch { /* unavailable storage holds no handoff */ }
  try { storage.removeItem(PENDING_HANDOFF_KEY); } catch { /* nothing more can be done */ }
  if (raw === null) return undefined;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
    const record = value as Record<string, unknown>;
    if (Object.keys(record).length !== 2 || typeof record.state !== 'string' || typeof record.verifier !== 'string' || !STATE.test(record.state) || !VERIFIER.test(record.verifier)) return undefined;
    return { state: record.state, verifier: record.verifier };
  } catch { return undefined; }
}

export interface CompleteIdentityReturnOptions { callback: IdentityReturn; storage: HandoffStorage | undefined; origin: string; fetch: typeof fetch; }
/**
 * Exchanges a returned code for the control-plane identity session. Every page
 * load ends the pending handoff: without a return it is discarded unused.
 */
export async function completeIdentityReturn(options: CompleteIdentityReturnOptions): Promise<IdentityOutcome> {
  const pending = takePendingHandoff(options.storage);
  const { callback } = options;
  if (callback.kind === 'none') return 'none';
  if (callback.kind !== 'success' || !pending || callback.state !== pending.state) return 'failed';
  try {
    const response = await options.fetch(IDENTITY_SESSIONS_PATH, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ version: 'v1', code: callback.code, verifier: pending.verifier, audience: options.origin }),
      credentials: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
    });
    if (response.status !== 201) return 'failed';
    const body: unknown = await response.json();
    if (!body || typeof body !== 'object' || Array.isArray(body)) return 'failed';
    const record = body as Record<string, unknown>;
    return Object.keys(record).length === 2 && record.version === 'v1' && record.result === 'authenticated' ? 'authenticated' : 'failed';
  } catch { return 'failed'; }
}

/** What the application screen needs: the outcome of this load's return, and a way to start a new handoff. */
export interface IdentitySignInPort { readonly outcome: Promise<IdentityOutcome>; start(handle: string): Promise<void>; }
