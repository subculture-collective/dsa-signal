/** The order of the sign-in steps before Matrix: membership service, Foundation, proof. */
import { beginIdentitySignIn, completeIdentityReturn, type HandoffStorage, type IdentityOutcome, type IdentityReturn, type IdentitySignInPort } from './identity-handoff';
import { acceptMembershipReturn, beginMembership, MAX_AGE_MS, proveMembership, type MembershipReturn, type MembershipStore } from './membership';

export interface SignInOptions {
  origin: string;
  foundationBaseUrl: string | undefined;
  /** Without a membership service, a person signs in but gets no entitlement. */
  membershipUrl: string | undefined;
  storage: HandoffStorage | undefined;
  store: MembershipStore;
  fetch: typeof fetch;
  navigate(url: string): void;
  identityReturn: IdentityReturn;
  membershipReturn: MembershipReturn;
}

/**
 * The membership service comes first, because a new member waits there for an email, and the
 * identity session that the Foundation step creates lasts only five minutes when it is idle.
 */
export function createSignIn(options: SignInOptions): IdentitySignInPort {
  const { origin, foundationBaseUrl, membershipUrl, storage, store, navigate } = options;
  const signIn = async (handle: string) => navigate(await beginIdentitySignIn({ handle, origin, foundationBaseUrl, storage }));
  const settle = async (): Promise<IdentityOutcome> => {
    // Always first: every page load ends a pending Foundation handoff.
    const identity = await completeIdentityReturn({ callback: options.identityReturn, storage, origin, fetch: options.fetch });
    if (!membershipUrl || identity === 'failed') return identity;
    if (identity === 'authenticated') return await proveMembership({ store, origin, fetch: options.fetch }) ? 'authenticated' : 'failed';
    if (options.membershipReturn.kind === 'none') { await store.expire(Date.now() - MAX_AGE_MS).catch(() => undefined); return 'none'; }
    const handle = await acceptMembershipReturn({ callback: options.membershipReturn, store });
    if (handle === undefined) return 'failed';
    try { await signIn(handle); } catch { return 'failed'; }
    // The page is leaving for the Foundation, so the screen keeps showing that sign-in is in progress.
    return new Promise(() => undefined);
  };
  return {
    outcome: settle(),
    start: async handle => membershipUrl ? navigate(await beginMembership({ handle, membershipUrl, store })) : signIn(handle),
  };
}
