import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { chatName } from '../../matrix/identifiers';
import type { DirectConversation, DirectTrustState, MatrixGateway, MatrixRoomId, MatrixTransactionId, TimelineTextMessage, VerificationState } from '../../matrix';

export const deliveryCopy: Record<TimelineTextMessage['delivery'], string> = {
  decrypting: 'Decrypting…',
  'decryption-failed': 'This message could not be decrypted.',
  'local-pending': 'Sending…',
  'homeserver-accepted': 'Sent',
  synced: 'Sent',
  failed: 'Not sent',
};

export interface PendingTextAttempt {
  readonly roomId: MatrixRoomId;
  readonly peerUserId: DirectConversation['peerUserId'];
  readonly roomEpoch: DirectConversation['roomEpoch'];
  readonly body: string;
  readonly transactionId: MatrixTransactionId;
}

export const orderedTimeline = (messages: readonly TimelineTextMessage[]): readonly TimelineTextMessage[] =>
  [...messages].sort((left, right) => left.timestamp - right.timestamp || left.localId.localeCompare(right.localId));

export const createTransactionId = (): MatrixTransactionId => {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID() as MatrixTransactionId;
  if (!globalThis.crypto?.getRandomValues) throw new Error('secure transaction identity unavailable');
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40; bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}` as MatrixTransactionId;
};

export function TrustWarnings({ trust }: { readonly trust?: DirectTrustState }) {
  if (!trust) return <p className="text-sm text-ink-muted">Checking the encryption…</p>;
  const peer = trust.peer; const warnings: string[] = [];
  if (!peer.identityKnown) warnings.push('Chat does not know this person’s encryption keys yet. They have to sign in to chat first.');
  else if (peer.awaitingApproval) warnings.push('This person’s encryption keys changed. Compare emoji again before you write.');
  else if (!peer.crossSigningVerified) warnings.push('You have not verified this person yet. Compare emoji before you write.');
  else if (peer.devices.some(device => !device.known || !device.verified || !device.ownerSigned)) warnings.push('This person uses a device that they have not confirmed themselves.');
  if (!warnings.length && !trust.sendReady) warnings.push('Checking the encryption again…');
  if (!warnings.length) return <p className="text-sm font-bold text-ok-text">You have verified this person. Messages are encrypted for the two of you.</p>;
  return <ul aria-label="Before you can write" className="space-y-2 text-sm leading-5 text-warn-text">{warnings.map(warning => <li key={warning} className="border-l-4 border-warn-text pl-3">{warning}</li>)}</ul>;
}

export function VerificationFlow({ conversation, verification, verified, gateway, announce }: { readonly conversation: DirectConversation; readonly verification?: VerificationState; readonly verified: boolean; readonly gateway: MatrixGateway; readonly announce: (copy: string) => void }) {
  const [action, setAction] = useState<string>();
  const usedActions = useRef(new Set<string>());
  const phase = verification?.phase ?? 'idle'; const sas = phase === 'sas-shown' ? verification?.sas : undefined;
  // Before the next paint: a later reset could forget a click on a button that is already on the screen.
  useLayoutEffect(() => { usedActions.current.clear(); setAction(undefined); }, [conversation.roomId, conversation.peerUserId, conversation.roomEpoch, phase]);
  const request = { roomId: conversation.roomId, peerUserId: conversation.peerUserId, roomEpoch: conversation.roomEpoch };
  const invoke = (next: string, command: () => Promise<void>) => {
    if (action || usedActions.current.has(next)) return;
    usedActions.current.add(next); setAction(next); announce('Working…');
    void command().then(() => announce('')).catch(() => { usedActions.current.delete(next); announce('That did not work. Try again.'); }).finally(() => setAction(undefined));
  };
  const button = (label: string, actionName: string, command: () => Promise<void>, tone = 'border-brand-text bg-brand-text text-on-brand') => <button type="button" disabled={Boolean(action) || usedActions.current.has(actionName)} onClick={() => invoke(actionName, command)} className={`border-2 px-3 py-2 text-sm font-black uppercase ${tone} disabled:cursor-not-allowed disabled:opacity-60`}>{action === actionName ? 'Working…' : label}</button>;
  const ended = phase === 'cancelled' || phase === 'failed';
  if (phase === 'done' || (verified && (phase === 'idle' || ended))) return null;
  const cancel = () => button('Cancel', 'cancel', () => gateway.cancelSas(request), 'border-line bg-surface-raised text-ink');
  return <section aria-labelledby="verification-heading" className="border-2 border-ink bg-surface p-4"><h3 id="verification-heading" className="font-mono text-sm font-black uppercase">Compare emoji</h3>
    {ended && <p className="mt-2 text-sm font-bold">{phase === 'failed' ? 'The comparison failed. The emoji did not match, or the connection was lost.' : 'The comparison was cancelled.'}</p>}
    {(phase === 'idle' || ended) && (conversation.membership === 'joined'
      ? <><p className="mt-2 text-sm">This proves that nobody reads along. Call the other person or meet them, then start.</p><div className="mt-3">{button('Start comparing', 'initiate', () => gateway.initiateSas(request))}</div></>
      : <p className="mt-2 text-sm">You can compare emoji when the other person has joined.</p>)}
    {phase === 'requested' && verification?.direction === 'incoming' && <><p className="mt-2 text-sm font-bold">This person wants to compare emoji with you. Call them or meet them first.</p><div className="mt-3 flex gap-2">{button('Accept', 'accept', () => gateway.acceptSas(request))}{cancel()}</div></>}
    {phase === 'requested' && verification?.direction === 'outgoing' && <><p className="mt-2 text-sm">Waiting for the other person to accept.</p><div className="mt-3">{cancel()}</div></>}
    {(phase === 'accepted' || phase === 'ready' || phase === 'started') && <p className="mt-2 text-sm">Preparing the emoji…</p>}
    {phase === 'ready' && <div className="mt-3">{cancel()}</div>}
    {phase === 'sas-shown' && sas && <div className="mt-3"><p className="text-sm font-bold">Call the other person or meet them. Do both screens show the same emoji in the same order?</p><ol aria-label="Emoji comparison" className="mt-3 grid grid-cols-3 gap-2">{sas.emojis.map(item => <li key={`${item.emoji}-${item.label}`} className="border-2 border-line p-2 text-center"><span aria-hidden="true" className="block text-2xl">{item.emoji}</span><span className="text-xs font-bold">{item.label}</span></li>)}</ol><p className="mt-3 font-mono text-lg font-black" aria-label={`Decimal comparison: ${sas.decimals.join(', ')}`}>{sas.decimals.join(' · ')}</p><div className="mt-4 flex flex-wrap gap-2">{button('They match', 'confirm', () => gateway.confirmSas(request), 'border-brand-text bg-brand-text text-on-brand')}{button('They do not match', 'mismatch', () => gateway.mismatchSas(request), 'border-warn-text bg-warn-tint text-warn-text')}{button('Cancel', 'cancel', () => gateway.cancelSas(request), 'border-line bg-surface-raised text-ink')}</div></div>}
    {phase === 'confirming' && <p className="mt-2 text-sm font-bold">Waiting for the other person to confirm.</p>}
  </section>;
}

export interface RoomSubscriptions { readonly stop: () => void; }
export function stopAll(unsubscribes: readonly (() => void)[]): void {
  for (const unsubscribe of unsubscribes) {
    try { unsubscribe(); } catch { /* cleanup is best-effort; remaining feeds must still stop */ }
  }
}
/** Starts all room feeds atomically; a partial start is immediately unwound. */
export function subscribeRoomFeeds(gateway: MatrixGateway, identity: DirectConversation, listeners: { timeline: (messages: readonly TimelineTextMessage[]) => void; trust: (trust: DirectTrustState) => void; verification: (verification: VerificationState) => void }): RoomSubscriptions {
  const stops: (() => void)[] = [];
  try {
    stops.push(gateway.subscribeTimeline(identity, listeners.timeline));
    stops.push(gateway.subscribeDirectTrust(identity, listeners.trust));
    stops.push(gateway.subscribeVerification(identity, listeners.verification));
  } catch (error) { stopAll(stops); throw error; }
  return { stop: () => stopAll(stops) };
}

/** Deliberately forwards the retained, opaque transaction identity without displaying it. */
export const submitExactAttempt = (gateway: MatrixGateway, attempt: PendingTextAttempt): Promise<void> => gateway.sendDirectText(attempt);

export function ConversationView({ conversation, gateway, pendingAttempt, onPendingAttempt }: { readonly conversation: DirectConversation; readonly gateway: MatrixGateway; readonly pendingAttempt?: PendingTextAttempt; readonly onPendingAttempt: (expected: PendingTextAttempt | undefined, next: PendingTextAttempt | undefined) => boolean }) {
  const [messages, setMessages] = useState<readonly TimelineTextMessage[]>([]); const [trust, setTrust] = useState<DirectTrustState>(); const [verification, setVerification] = useState<VerificationState>();
  const [body, setBody] = useState(''); const [sending, setSending] = useState(false); const [notice, setNotice] = useState('');
  const activeAttempt = useRef<PendingTextAttempt | undefined>(undefined);
  const roomId = conversation.roomId;
  const identity = `${conversation.roomId}\u0000${conversation.peerUserId}\u0000${conversation.roomEpoch}`;
  useEffect(() => {
    let active = true;
    setMessages([]); setTrust(undefined); setVerification(undefined); setBody(''); setSending(false); setNotice('');
    try {
      const feeds = subscribeRoomFeeds(gateway, conversation, {
        timeline: next => { if (active) setMessages(next.filter(message => message.identity.roomId === roomId && message.identity.peerUserId === conversation.peerUserId && message.peerUserId === conversation.peerUserId && message.identity.roomEpoch === conversation.roomEpoch)); },
        trust: next => { if (active && next.roomId === roomId && next.peerUserId === conversation.peerUserId && next.roomEpoch === conversation.roomEpoch && next.peer.userId === conversation.peerUserId) setTrust(next); },
        verification: next => { if (active && next.roomId === roomId && next.peerUserId === conversation.peerUserId && next.roomEpoch === conversation.roomEpoch) setVerification(next); },
      });
      return () => { active = false; feeds.stop(); };
    } catch { if (active) setNotice('The conversation could not be loaded. Reload this page.'); return () => { active = false; }; }
  }, [gateway, identity]);
  const currentAttempt = pendingAttempt && pendingAttempt.roomId === roomId && pendingAttempt.peerUserId === conversation.peerUserId && pendingAttempt.roomEpoch === conversation.roomEpoch ? pendingAttempt : undefined;
  const sendReady = conversation.membership === 'joined' && trust?.sendReady === true && !sending;
  const canSend = sendReady && !currentAttempt;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (activeAttempt.current || !sendReady) return;
    let attempt: PendingTextAttempt | undefined = currentAttempt;
    if (!attempt) {
      if (!canSend || !body.trim()) return;
      try { attempt = { roomId, peerUserId: conversation.peerUserId, roomEpoch: conversation.roomEpoch, body, transactionId: createTransactionId() }; } catch { setNotice('The message was not sent. Reload this page and try again.'); return; }
      // Reserve the exact transaction in shared state before transport starts.
      // A remount can therefore never launch a successor behind an untracked send.
      if (!onPendingAttempt(undefined, attempt)) return;
    }
    if (!attempt) return;
    activeAttempt.current = attempt;
    setSending(true); setNotice('Sending…');
    void submitExactAttempt(gateway, attempt).then(() => { onPendingAttempt(attempt, undefined); setBody(''); setNotice('Sent.'); }).catch(() => { onPendingAttempt(attempt, attempt); setNotice('The server did not confirm the message. Try again.'); }).finally(() => { activeAttempt.current = undefined; setSending(false); });
  };
  const peerName = chatName(conversation.peerUserId, gateway.localUserId);
  return <section aria-labelledby="conversation-heading" className="border-2 border-ink bg-surface-raised p-5 shadow-[6px_6px_0_0_var(--brand-tint)] sm:p-6"><h2 id="conversation-heading" className="break-all text-2xl font-black text-ink"><bdi dir="ltr" className="select-text">{peerName}</bdi></h2><p role="status" aria-live="polite" aria-atomic="true" className="sr-only">{notice}</p>
    <div className="mt-5 grid gap-5 lg:grid-cols-[1.2fr_0.8fr]"><div><section aria-labelledby="timeline-heading" className="border-2 border-line bg-surface p-4"><h3 id="timeline-heading" className="font-mono text-sm font-bold uppercase">Messages</h3><ol className="mt-4 space-y-3">{orderedTimeline(messages).map(message => <li key={message.localId} className={`border-l-4 p-3 ${message.direction === 'outgoing' ? 'border-brand-text bg-surface-raised' : 'border-line bg-surface-raised'}`}><p className="text-xs font-bold text-ink-muted">{message.direction === 'outgoing' ? 'You' : peerName}{message.direction === 'incoming' && message.delivery === 'synced' ? '' : ` · ${deliveryCopy[message.delivery]}`}</p>{'plaintext' in message && <p className="mt-2 whitespace-pre-wrap text-sm text-ink">{message.plaintext}</p>}</li>)}</ol>{!messages.length && <p className="mt-3 text-sm text-ink-muted">No messages yet.</p>}</section>
      <form onSubmit={submit} className="mt-5 border-2 border-line bg-surface p-4"><label htmlFor="direct-text" className="block text-sm font-bold">Message<textarea id="direct-text" value={body} onChange={event => setBody(event.target.value)} disabled={!canSend} rows={3} className="mt-2 block w-full border-2 border-line bg-surface p-3 text-ink disabled:cursor-not-allowed disabled:opacity-60" /></label>{currentAttempt ? <p className="mt-2 border-l-4 border-warn-text pl-3 text-xs font-bold text-warn-text">The server did not confirm this message. Try again to send the same message.</p> : <p className="mt-2 text-xs text-ink-muted">{canSend ? 'Only the two of you can read this.' : conversation.membership !== 'joined' ? 'You can write when the other person has joined and you have compared emoji.' : 'You can write when you have compared emoji.'}</p>}<button type="submit" disabled={!sendReady || (!currentAttempt && !body.trim())} className="mt-3 border-2 border-brand-text bg-brand-text px-4 py-2 font-black uppercase text-on-brand disabled:cursor-not-allowed disabled:opacity-60">{sending ? 'Sending…' : currentAttempt ? 'Try again' : 'Send'}</button></form></div>
      <aside className="space-y-5"><section aria-labelledby="trust-heading" className="border-2 border-line bg-surface p-4"><h3 id="trust-heading" className="font-mono text-sm font-bold uppercase">Encryption</h3><div className="mt-3"><TrustWarnings trust={trust} /></div></section><VerificationFlow conversation={conversation} verification={verification} verified={trust?.peer.crossSigningVerified === true} gateway={gateway} announce={setNotice} /></aside></div>
  </section>;
}
