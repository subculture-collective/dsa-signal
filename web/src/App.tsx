import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type MutableRefObject } from 'react';
import { ConversationView, type PendingTextAttempt } from './features/conversations/ConversationView';
import type { DirectConversation, DirectInvitation, LocalIdentityObservation, MatrixRuntime, MatrixSecurityState, MatrixUserId } from './matrix';
import { chatName, completeMatrixUserId } from './matrix/identifiers';
import type { IdentityOutcome, IdentitySignInPort } from './auth/identity-handoff';
import { AppHeader } from './suite';

type RoomOperation = 'create' | 'join' | undefined;

const runtimeKeys = new WeakMap<object, number>();
let nextRuntimeKey = 0;
const roomControlsAuthorityKey = (runtime: MatrixRuntime | undefined, state: MatrixSecurityState): string => {
  if (!runtime) return `none:${state}`;
  let runtimeKey = runtimeKeys.get(runtime);
  if (!runtimeKey) { runtimeKey = ++nextRuntimeKey; runtimeKeys.set(runtime, runtimeKey); }
  return `${runtimeKey}:${state}`;
};

type ConversationIdentity = Pick<DirectConversation, 'roomId' | 'peerUserId' | 'roomEpoch'>;

export const conversationIdentity = ({ roomId, peerUserId, roomEpoch }: ConversationIdentity): string => `${roomId}\u0000${peerUserId}\u0000${roomEpoch}`;
export const attemptIdentity = ({ roomId, peerUserId, roomEpoch }: Pick<PendingTextAttempt, 'roomId' | 'peerUserId' | 'roomEpoch'>): string => `${roomId}\u0000${peerUserId}\u0000${roomEpoch}`;
const maximumRetainedAttempts = 8;

/** Transaction CAS for unresolved in-memory attempts. Capacity never evicts live work. */
export function applyPendingAttemptCas(
  current: ReadonlyMap<string, PendingTextAttempt>,
  expected: PendingTextAttempt | undefined,
  next: PendingTextAttempt | undefined,
): ReadonlyMap<string, PendingTextAttempt> | undefined {
  const identity = attemptIdentity(next ?? expected!);
  const existing = current.get(identity);
  if (expected === undefined ? existing !== undefined || current.size >= maximumRetainedAttempts : existing?.transactionId !== expected.transactionId) return undefined;
  if (next && (attemptIdentity(next) !== identity || (expected && next.transactionId !== expected.transactionId))) return undefined;
  const updated = new Map(current);
  if (next) updated.set(identity, next); else updated.delete(identity);
  return updated;
}

const stateCopy: Record<MatrixSecurityState, { label: string; title: string; detail: string }> = {
  starting: { label: 'Starting', title: 'Getting ready', detail: 'Checking the encryption keys in this browser.' },
  blocked: { label: 'Signed out', title: 'Sign in to chat', detail: 'Chat is for members. You confirm your membership when you sign in.' },
  'recovery-required': { label: 'No keys', title: 'This browser does not have your keys', detail: 'Your encryption keys exist only in the browser where you first set up chat. If you still have that browser, use chat there. If you signed out there or its data is gone, this account cannot use chat for now.' },
  follower: { label: 'Other tab', title: 'Chat is open in another tab', detail: 'Chat runs in one tab at a time. Continue there, or close that tab and reload this page.' },
  unverified: { label: 'Checking', title: 'Checking this browser', detail: 'Chat is making sure that the keys in this browser are yours. You can write when it is done.' },
  ready: { label: 'Ready', title: 'Chat is ready', detail: 'Your encryption keys are in this browser. Keep using this browser for chat.' },
  stopped: { label: 'Stopped', title: 'Chat stopped', detail: 'Chat is no longer running in this tab. Reload this page to continue.' },
  failed: { label: 'Stopped', title: 'Chat stopped', detail: 'Chat could not start, or it stopped to protect your messages. Check your connection and reload this page. You are still signed in.' },
};

const tone = {
  warn: { panel: 'border-warn-text shadow-[6px_6px_0_0_var(--warn-tint)]', badge: 'border-warn-text bg-warn-tint text-warn-text' },
  danger: { panel: 'border-danger-text shadow-[6px_6px_0_0_var(--danger-tint)]', badge: 'border-danger-text bg-danger-tint text-danger-text' },
  ok: { panel: 'border-ok-text shadow-[6px_6px_0_0_var(--ok-tint)]', badge: 'border-ok-text bg-ok-tint text-ok-text' },
  neutral: { panel: 'border-line shadow-[6px_6px_0_0_var(--surface-raised)]', badge: 'border-line bg-surface-raised text-ink' },
};

const stateTone: Record<MatrixSecurityState, { panel: string; badge: string }> = {
  starting: tone.warn,
  blocked: tone.neutral,
  'recovery-required': tone.danger,
  follower: tone.neutral,
  unverified: tone.warn,
  ready: tone.ok,
  stopped: tone.danger,
  failed: tone.danger,
};

/** Keeps a redirecting sign-in action single-flight without surfacing its failure details. */
export function beginSingleFlight(
  flightRef: MutableRefObject<Promise<void> | undefined>,
  action: () => Promise<void>,
  onFailure: () => void,
): Promise<void> {
  if (flightRef.current) return flightRef.current;
  const flight = Promise.resolve().then(action).catch(() => {
    flightRef.current = undefined;
    onFailure();
  });
  flightRef.current = flight;
  return flight;
}

/** First sign-in step: a DSA handle starts the Foundation identity handoff. */
export function IdentitySignIn({ identity, outcome }: { readonly identity?: IdentitySignInPort; readonly outcome: IdentityOutcome | 'checking' }) {
  const [handle, setHandle] = useState('');
  const [starting, setStarting] = useState(false);
  const [notice, setNotice] = useState('');
  const flight = useRef<Promise<void> | undefined>(undefined);
  const checking = outcome === 'checking';
  const start = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!identity || checking || starting) return;
    const trimmed = handle.trim();
    if (!trimmed) { setNotice('Enter your DSA handle.'); return; }
    setStarting(true);
    setNotice('');
    void beginSingleFlight(flight, () => identity.start(trimmed), () => {
      setStarting(false);
      setNotice('Sign-in could not be started. Please try again.');
    });
  };
  const message = notice || (outcome === 'failed' ? 'Sign-in could not be completed. Please try again.' : '');
  return (
    <section aria-labelledby="identity-heading" className="border border-line bg-surface-raised p-5">
      <h2 id="identity-heading" className="font-mono text-sm font-bold uppercase tracking-[0.12em]">Sign in</h2>
      <p className="mt-2 text-sm leading-6 text-ink-muted">Sign in with your DSA account. You confirm it on the DSA site and then come back here.</p>
      <form onSubmit={start} className="mt-4 space-y-3">
        <label className="block text-sm font-bold" htmlFor="dsa-handle">DSA handle
          <input id="dsa-handle" value={handle} onChange={event => setHandle(event.target.value)} disabled={checking || starting} autoCapitalize="off" autoComplete="username" spellCheck={false} className="mt-1 block w-full border-2 border-line bg-surface px-3 py-2 text-base text-ink disabled:cursor-not-allowed disabled:opacity-60" />
        </label>
        <button type="submit" disabled={!identity || checking || starting} className="w-full border-2 border-brand-text bg-brand-text px-4 py-3 font-black uppercase text-on-brand hover:underline focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-brand-text disabled:cursor-not-allowed disabled:opacity-60">{checking ? 'Checking sign-in…' : starting ? 'Opening DSA sign-in…' : 'Continue with DSA'}</button>
      </form>
      {message && <p role="status" aria-live="polite" aria-atomic="true" className="mt-3 text-sm font-bold text-danger-text">{message}</p>}
    </section>
  );
}

export function SecurityState({ state }: { readonly state: MatrixSecurityState }) {
  const copy = stateCopy[state];
  const tone = stateTone[state];

  return (
    <section aria-labelledby="security-heading" className={`border-2 bg-surface p-5 ${tone.panel} sm:p-6`}>
      <p role="status" aria-atomic="true" className="sr-only">{copy.label}: {copy.title}. {copy.detail}</p>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <h2 id="security-heading" className="text-2xl font-black uppercase tracking-tight text-ink">{copy.title}</h2>
        <span className={`border px-2 py-1 font-mono text-xs font-black uppercase tracking-[0.12em] ${tone.badge}`}>{copy.label}</span>
      </div>
      <p className="mt-4 max-w-2xl text-sm leading-6 text-ink">{copy.detail}</p>
    </section>
  );
}

export function RoomControls({ state, runtime, invitations = [] }: { readonly state: MatrixSecurityState; readonly runtime?: MatrixRuntime; readonly invitations?: readonly DirectInvitation[] }) {
  return <RoomControlsAuthority key={roomControlsAuthorityKey(runtime, state)} state={state} runtime={runtime} invitations={invitations} />;
}

/** A changed runtime or security authority remounts this local, mutable form state. */
function RoomControlsAuthority({ state, runtime, invitations }: { readonly state: MatrixSecurityState; readonly runtime?: MatrixRuntime; readonly invitations: readonly DirectInvitation[] }) {
  const [peer, setPeer] = useState('');
  const [operation, setOperation] = useState<RoomOperation>();
  const [notice, setNotice] = useState('');
  const gateway = state === 'ready' ? runtime?.gateway : undefined;
  if (!gateway) return null;
  const busy = Boolean(operation);

  const createRoom = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (operation) return;
    const peerUserId = completeMatrixUserId(peer.trim(), gateway.localUserId);
    if (!peerUserId || peerUserId === gateway.localUserId) {
      setNotice('Enter the chat name of one other person.');
      return;
    }
    setOperation('create');
    setNotice('');
    try {
      await gateway.createDirectConversation({ peerUserId });
      setNotice('Invitation sent.');
      setPeer('');
    } catch {
      setNotice('The conversation could not be started. Check the chat name and try again.');
    } finally {
      setOperation(undefined);
    }
  };

  const joinRoom = async ({ roomId }: DirectInvitation) => {
    if (operation) return;
    setOperation('join');
    setNotice('');
    try {
      const joined = await gateway.joinDirectConversation({ roomId });
      if (joined.roomId !== roomId) throw new Error('room mismatch');
      setNotice('You joined the conversation.');
    } catch {
      setNotice('The conversation could not be joined. Try again.');
    } finally {
      setOperation(undefined);
    }
  };

  return (
    <section aria-labelledby="room-actions-heading" className="border-2 border-ink bg-surface p-5 shadow-[6px_6px_0_0_var(--brand-tint)] sm:p-6">
      {invitations.length > 0 && <section aria-labelledby="invitations-heading" className="mb-6">
        <h2 id="invitations-heading" className="text-xl font-black uppercase">Invitations</h2>
        <ul className="mt-3 space-y-2">{invitations.map(invitation => <li key={invitation.roomId} className="flex flex-wrap items-center justify-between gap-3 border-2 border-line p-3">
          <span className="text-sm"><bdi dir="ltr" className="select-text break-all font-bold">{chatName(invitation.inviterUserId, gateway.localUserId)}</bdi> wants to talk with you.</span>
          <button type="button" onClick={() => void joinRoom(invitation)} disabled={busy} aria-label={`Join ${chatName(invitation.inviterUserId, gateway.localUserId)}`} className="border-2 border-brand-text bg-brand-text px-3 py-2 font-black uppercase text-on-brand hover:underline focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-brand-text disabled:cursor-not-allowed disabled:opacity-60">{operation === 'join' ? 'Joining…' : 'Join'}</button>
        </li>)}</ul>
      </section>}
      <h2 id="room-actions-heading" className="text-xl font-black uppercase">New conversation</h2>
      <p className="mt-2 text-sm leading-6 text-ink-muted">Write to one other member. Your own chat name is <bdi dir="ltr" className="select-all font-bold text-ink">{chatName(gateway.localUserId, gateway.localUserId)}</bdi>. Give it to people who want to write to you.</p>
      <form onSubmit={createRoom} className="mt-4 flex flex-wrap items-end gap-3">
        <label className="block min-w-48 flex-1 text-sm font-bold" htmlFor="direct-peer">Their chat name
          <input id="direct-peer" value={peer} onChange={event => setPeer(event.target.value)} disabled={busy} autoCapitalize="off" autoComplete="off" spellCheck={false} className="mt-1 block w-full border-2 border-line bg-surface px-3 py-2 text-base disabled:cursor-not-allowed disabled:opacity-60" />
        </label>
        <button type="submit" disabled={busy} className="border-2 border-brand-text bg-brand-text px-3 py-2 font-black uppercase text-on-brand hover:underline focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-brand-text disabled:cursor-not-allowed disabled:opacity-60">{operation === 'create' ? 'Inviting…' : 'Invite'}</button>
      </form>
      {notice && <p role="status" aria-live="polite" aria-atomic="true" className="mt-4 border-l-4 border-ink pl-3 text-sm font-bold">{notice}</p>}
    </section>
  );
}

type TechnicalDetailsState = 'hidden' | 'loading' | 'shown';

/** Sensitive local continuity metadata is intentionally ephemeral and opt-in. */
export function TechnicalDetails({ state, runtime, conversation }: { readonly state: MatrixSecurityState; readonly runtime?: MatrixRuntime; readonly conversation?: DirectConversation }) {
  const [visibility, setVisibility] = useState<TechnicalDetailsState>('hidden');
  const [observation, setObservation] = useState<LocalIdentityObservation>();
  const [notice, setNotice] = useState('');
  const generation = useRef(0);
  const publishedScope = useRef('');
  const publishedRuntime = useRef<MatrixRuntime | undefined>(undefined);
  const showButton = useRef<HTMLButtonElement>(null);
  const hideButton = useRef<HTMLButtonElement>(null);
  const focusHideButton = useRef(false);
  const restoreShowButtonFocus = useRef(false);
  const scope = conversation ? conversationIdentity(conversation) : '';

  const conceal = () => {
    generation.current += 1;
    publishedScope.current = '';
    publishedRuntime.current = undefined;
    setObservation(undefined);
    setVisibility('hidden');
  };

  useEffect(() => {
    conceal();
    // Scope, runtime, and security changes revoke a request before it can publish.
    return () => { generation.current += 1; };
  }, [runtime, state, scope]);

  const reveal = () => {
    if (state !== 'ready' || !runtime?.gateway || visibility !== 'hidden') return;
    const requestGeneration = generation.current + 1;
    generation.current = requestGeneration;
    setNotice('');
    setVisibility('loading');
    void runtime.gateway.observeLocalIdentity().then(next => {
      if (generation.current !== requestGeneration) return;
      publishedScope.current = scope;
      publishedRuntime.current = runtime;
      setObservation(next);
      focusHideButton.current = true;
      setVisibility('shown');
    }).catch(() => {
      if (generation.current !== requestGeneration) return;
      setObservation(undefined);
      setVisibility('hidden');
      setNotice('The technical details could not be shown. Try again.');
    });
  };

  const reference = (label: string, value: string) => <div className="border-l-4 border-brand-text pl-3" key={label}><dt className="font-mono text-[11px] font-bold uppercase tracking-[0.12em] text-ink-muted">{label}</dt><dd className="mt-1 select-text break-all font-mono text-sm text-ink"><bdi dir="ltr">{value}</bdi></dd></div>;
  const canReveal = state === 'ready' && Boolean(runtime?.gateway);
  // Rendering is also scope/runtime gated, so a prop replacement cannot flash old metadata before effects run.
  const shown = state === 'ready' && Boolean(runtime?.gateway) && visibility === 'shown' && publishedScope.current === scope && publishedRuntime.current === runtime;
  useLayoutEffect(() => {
    if (focusHideButton.current && shown) {
      focusHideButton.current = false;
      hideButton.current?.focus();
      return;
    }
    if (!restoreShowButtonFocus.current || visibility !== 'hidden') return;
    restoreShowButtonFocus.current = false;
    showButton.current?.focus();
  }, [shown, visibility]);
  return <section aria-labelledby="technical-details-heading" className="border-2 border-line bg-surface-raised p-5">
    <h2 id="technical-details-heading" className="font-mono text-sm font-bold uppercase tracking-[0.12em] text-ink">Technical details</h2>
    <p id="technical-details-privacy" className="mt-3 border-l-4 border-warn-text pl-3 text-sm leading-6 text-warn-text">These values identify your account and this browser. Show them only to someone who helps you with chat, and hide them afterwards.</p>
    {shown ? <><dl className="mt-5 space-y-4">{reference('Account', observation!.userId)}{reference('Device', observation!.deviceId)}{reference('Browser profile', observation!.profileRef)}{reference('Cross-signing identity', observation!.crossSigningMasterRef)}{conversation && reference('Room reference', conversation.roomId)}</dl><button ref={hideButton} type="button" onClick={() => { restoreShowButtonFocus.current = true; conceal(); }} className="mt-5 w-full border-2 border-brand-text px-3 py-2 font-black uppercase text-brand-text focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-brand-text">Hide technical details</button></> : <button ref={showButton} type="button" onClick={reveal} disabled={!canReveal || visibility !== 'hidden'} aria-describedby="technical-details-privacy" className="mt-5 w-full border-2 border-brand-text bg-brand-text px-3 py-2 font-black uppercase text-on-brand focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-brand-text disabled:cursor-not-allowed disabled:opacity-60">{visibility === 'loading' ? 'Loading rehearsal references…' : 'Show technical details'}</button>}
    {notice && <p role="status" aria-live="polite" aria-atomic="true" className="mt-3 text-sm font-bold text-warn-text">{notice}</p>}
  </section>;
}

export function ConversationList({ conversations, localUserId, selectedRoomId, onSelect }: { readonly conversations: readonly DirectConversation[]; readonly localUserId: MatrixUserId; readonly selectedRoomId?: string; readonly onSelect: (conversation: DirectConversation) => void }) {
  return <nav aria-labelledby="conversations-heading" className="border-2 border-line bg-surface-raised p-5">
    <h2 id="conversations-heading" className="font-mono text-sm font-bold uppercase tracking-[0.12em]">Conversations</h2>
    {conversations.length === 0 ? <p className="mt-3 text-sm leading-6 text-ink-muted">No conversations yet.</p> : <ul className="mt-3 space-y-2">{conversations.map(conversation => <li key={conversation.roomId}><button type="button" onClick={() => onSelect(conversation)} aria-current={selectedRoomId === conversation.roomId ? 'page' : undefined} className={`w-full border-2 p-3 text-left ${selectedRoomId === conversation.roomId ? 'border-brand-text border-l-8 bg-brand-tint text-ink' : 'border-line bg-surface text-ink'} focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-brand-text`}><bdi dir="ltr" className="block select-text break-all font-bold">{chatName(conversation.peerUserId, localUserId)}</bdi>{conversation.membership !== 'joined' && <span className="mt-1 block text-xs">Invited, has not joined yet</span>}</button></li>)}</ul>}
  </nav>;
}

/** How long the screen waits for the gateway to prove readiness again. */
const REPROOF_GRACE_MS = 1_500;

export default function App({ runtime, identity }: { readonly runtime?: MatrixRuntime; readonly identity?: IdentitySignInPort }) {
  const [security, setSecurity] = useState<MatrixSecurityState>('starting');
  const [identityOutcome, setIdentityOutcome] = useState<IdentityOutcome | 'checking'>(identity ? 'checking' : 'none');
  const [signingIn, setSigningIn] = useState(false);
  const [signInNotice, setSignInNotice] = useState('');
  const [loggingOut, setLoggingOut] = useState(false);
  const [confirmingLogout, setConfirmingLogout] = useState(false);
  const [conversations, setConversations] = useState<readonly DirectConversation[]>([]);
  const [selected, setSelected] = useState<DirectConversation>();
  const [invitations, setInvitations] = useState<readonly DirectInvitation[]>([]);
  // Attempts stay in memory only and their full room/peer/epoch identity is the key.
  // A bounded retained attempt can never be read by a later incarnation of the line.
  const [pendingAttempts, setRawPendingAttempts] = useState<ReadonlyMap<string, PendingTextAttempt>>(new Map());
  const pendingAttemptsRef = useRef<ReadonlyMap<string, PendingTextAttempt>>(new Map());
  const replacePendingAttempts = (next: ReadonlyMap<string, PendingTextAttempt>) => {
    const retained = new Map(next);
    pendingAttemptsRef.current = retained;
    setRawPendingAttempts(retained);
  };
  const settlePendingAttempt = (expected: PendingTextAttempt | undefined, next: PendingTextAttempt | undefined): boolean => {
    const updated = applyPendingAttemptCas(pendingAttemptsRef.current, expected, next);
    if (!updated) return false;
    replacePendingAttempts(updated);
    return true;
  };
  const signInFlight = useRef<Promise<void> | undefined>(undefined);

  useEffect(() => {
    let subscribed = true;
    let unsubscribe: (() => void) | undefined;
    let reproof: ReturnType<typeof setTimeout> | undefined;
    if (!runtime) {
      setSecurity('blocked');
      return;
    }
    void runtime.startup.then(state => {
      if (!subscribed) return;
      setSecurity(state);
      const gateway = runtime.gateway;
      let shown = state;
      const show = (next: MatrixSecurityState) => { shown = next; setSecurity(next); };
      if (gateway) unsubscribe = gateway.subscribeSecurityState(next => {
        if (!subscribed) return;
        // Any room, key or device event makes the gateway prove readiness again
        // and refuse actions meanwhile. Clear the screen only if that proof does
        // not arrive, so a passing event does not discard half-typed text.
        if (next === 'unverified' && shown === 'ready') { reproof ??= setTimeout(() => show(next), REPROOF_GRACE_MS); return; }
        // The gateway blocks itself when it sees something unsafe. The session is
        // still stored, and signing in again would replace this browser's keys.
        clearTimeout(reproof); reproof = undefined; show(next === 'blocked' ? 'failed' : next);
      });
    }).catch(() => { if (subscribed) setSecurity('failed'); });
    return () => { subscribed = false; clearTimeout(reproof); unsubscribe?.(); };
  }, [runtime]);

  useEffect(() => {
    if (!identity) { setIdentityOutcome('none'); return; }
    let live = true;
    setIdentityOutcome('checking');
    identity.outcome.then(next => { if (live) setIdentityOutcome(next); }, () => { if (live) setIdentityOutcome('failed'); });
    return () => { live = false; };
  }, [identity]);

  useEffect(() => {
    if (security !== 'ready' || !runtime?.gateway) { setConversations([]); setSelected(undefined); replacePendingAttempts(new Map()); return; }
    try {
      return runtime.gateway.subscribeDirectConversations(next => {
        setConversations(next);
        setSelected(current => next.find(conversation => current && conversationIdentity(conversation) === conversationIdentity(current)) ?? next[0]);
        const live = new Set(next.map(conversationIdentity));
        replacePendingAttempts(new Map([...pendingAttemptsRef.current].filter(([identity]) => live.has(identity))));
      });
    } catch { setConversations([]); setSelected(undefined); replacePendingAttempts(new Map()); return; }
  }, [runtime, security]);

  useEffect(() => {
    if (security !== 'ready' || !runtime?.gateway) return;
    const stop = runtime.gateway.subscribeDirectInvitations(setInvitations);
    return () => { stop(); setInvitations([]); };
  }, [runtime, security]);

  const signIn = () => {
    if (!runtime || signingIn || security === 'starting') return;
    setSigningIn(true);
    setSignInNotice('');
    void beginSingleFlight(signInFlight, () => runtime.startSignIn(), () => {
      setSigningIn(false);
      setSignInNotice('Sign-in could not be started. Please try again.');
    });
  };
  const showSignIn = security === 'blocked' || security === 'recovery-required';
  const showReload = security === 'failed' || security === 'stopped' || security === 'follower';
  const canLogout = Boolean(runtime) && (security === 'ready' || security === 'unverified');
  const logout = () => {
    if (!runtime || !canLogout || loggingOut) return;
    setLoggingOut(true); setConfirmingLogout(false);
    void runtime.logout().then(() => setSecurity('blocked')).catch(() => setSignInNotice('Sign-out could not be completed.')).finally(() => setLoggingOut(false));
  };

  return (
    <>
    <AppHeader />
    <main className="px-4 py-5 selection:bg-brand-tint selection:text-ink sm:px-8 sm:py-10">
      <div className="mx-auto max-w-6xl">
        <div className="border-b-2 border-line pb-5">
          <h1 className="text-3xl font-black uppercase leading-none tracking-tight text-ink sm:text-5xl">Chat</h1>
          <p className="mt-4 max-w-2xl text-base leading-7 text-ink-muted">Private conversations between two members. Messages are encrypted in your browser, so the server cannot read them. It can see who you write to, and when.</p>
        </div>
        <div className="mt-7 grid gap-6 xl:grid-cols-[0.85fr_1.15fr]">
          <div className="space-y-6">
            <SecurityState state={security} />
            {showSignIn && identityOutcome !== 'authenticated' && <IdentitySignIn identity={identity} outcome={identityOutcome} />}
            {showSignIn && identityOutcome === 'authenticated' && <section className="border border-line bg-surface-raised p-5">
              <h2 className="font-mono text-sm font-bold uppercase tracking-[0.12em]">One more step</h2>
              <p className="mt-2 text-sm leading-6 text-ink-muted">Your membership is confirmed. Sign in directly with the secure service that carries the messages.</p>
              <button type="button" onClick={signIn} disabled={signingIn} className="mt-4 w-full border-2 border-brand-text bg-brand-text px-4 py-3 font-black uppercase text-on-brand hover:underline focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-brand-text disabled:cursor-not-allowed disabled:opacity-60">{signingIn ? 'Opening sign-in…' : 'Sign in'}</button>
              {signInNotice && <p role="status" aria-live="polite" aria-atomic="true" className="mt-3 text-sm font-bold text-danger-text">{signInNotice}</p>}
            </section>}
            {showReload && <button type="button" onClick={() => window.location.reload()} className="w-full border-2 border-brand-text bg-brand-text px-4 py-3 font-black uppercase text-on-brand hover:underline focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-brand-text">Reload</button>}
            <RoomControls key={roomControlsAuthorityKey(runtime, security)} state={security} runtime={runtime} invitations={invitations} />
            {canLogout && !confirmingLogout && <button type="button" onClick={() => setConfirmingLogout(true)} disabled={loggingOut} className="w-full border-2 border-ink px-4 py-3 font-black uppercase text-ink disabled:opacity-60">{loggingOut ? 'Signing out…' : 'Sign out'}</button>}
            {canLogout && confirmingLogout && <section role="alert" className="border-2 border-danger-text bg-danger-tint p-5 text-sm leading-6 text-ink">
              <p><strong>Signing out deletes your encryption keys from this browser.</strong> You cannot read your messages again, and this account cannot use chat for now. To stop for today, close the tab instead.</p>
              <div className="mt-4 flex flex-wrap gap-3">
                <button type="button" onClick={() => setConfirmingLogout(false)} className="border-2 border-ink bg-surface px-3 py-2 font-black uppercase text-ink">Stay signed in</button>
                <button type="button" onClick={logout} className="border-2 border-danger-text px-3 py-2 font-black uppercase text-danger-text">Sign out anyway</button>
              </div>
            </section>}
            {security === 'ready' && !loggingOut && <TechnicalDetails key={`references:${selected ? conversationIdentity(selected) : 'no-selection'}`} state={security} runtime={runtime} conversation={selected} />}
          </div>
          <div className="space-y-6">
            {security === 'ready' && runtime?.gateway && <ConversationList conversations={conversations} localUserId={runtime.gateway.localUserId} selectedRoomId={selected?.roomId} onSelect={setSelected} />}
            {security === 'ready' && selected && runtime?.gateway && <ConversationView key={`conversation:${conversationIdentity(selected)}`} conversation={selected} gateway={runtime.gateway} pendingAttempt={pendingAttempts.get(attemptIdentity(selected))} onPendingAttempt={settlePendingAttempt} />}
          </div>
        </div>
      </div>
    </main>
    </>
  );
}
