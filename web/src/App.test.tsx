import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App, { applyPendingAttemptCas, ConversationList, TechnicalDetails, RoomControls } from './App';
import type { PendingTextAttempt } from './features/conversations/ConversationView';
import type { IdentityOutcome, IdentitySignInPort } from './auth/identity-handoff';
import type { DirectConversation, DirectTrustState, MatrixGateway, MatrixRuntime, VerificationState } from './matrix';

const line = (peerUserId = '@first:test', roomEpoch = 1): DirectConversation => ({ roomId: '!shared:test' as never, peerUserId: peerUserId as never, roomEpoch, membership: 'joined' });
const trust = (conversation: DirectConversation): DirectTrustState => ({ roomId: conversation.roomId, peerUserId: conversation.peerUserId, roomEpoch: conversation.roomEpoch, sendReady: true, self: { userId: '@self:test' as never, identityKnown: true, crossSigningVerified: true, awaitingApproval: false, devices: [] }, peer: { userId: conversation.peerUserId, identityKnown: true, crossSigningVerified: true, awaitingApproval: false, devices: [] } });

afterEach(cleanup);

describe('App mounted conversation identity boundaries', () => {
  it('never evicts an unresolved attempt when the bounded reservation set is full', () => {
    let attempts: ReadonlyMap<string, PendingTextAttempt> = new Map();
    for (let index = 0; index < 8; index += 1) {
      const attempt: PendingTextAttempt = { roomId: `!room-${index}:test` as never, peerUserId: `@peer-${index}:test` as never, roomEpoch: 1, body: `text-${index}`, transactionId: `txn-${index}` as never };
      attempts = applyPendingAttemptCas(attempts, undefined, attempt)!;
    }
    const ninth: PendingTextAttempt = { roomId: '!room-9:test' as never, peerUserId: '@peer-9:test' as never, roomEpoch: 1, body: 'ninth', transactionId: 'txn-9' as never };
    expect(applyPendingAttemptCas(attempts, undefined, ninth)).toBeUndefined();
    expect([...attempts.values()].map(value => value.transactionId)).toEqual(Array.from({ length: 8 }, (_, index) => `txn-${index}`));
    const first = attempts.values().next().value!;
    const released = applyPendingAttemptCas(attempts, first, undefined)!;
    expect(applyPendingAttemptCas(released, undefined, ninth)?.get('!room-9:test\u0000@peer-9:test\u00001')).toEqual(ninth);
  });
  it('cleans subscriptions and remounts all conversation UI state when peer or epoch changes', async () => {
    let conversationsListener!: (next: readonly DirectConversation[]) => void;
    let trustListener!: (next: DirectTrustState) => void;
    let verificationListener!: (next: VerificationState) => void;
    const stops = [vi.fn(), vi.fn(), vi.fn(), vi.fn()];
    const gateway = {
      localUserId: '@self:own.test',
      subscribeDirectInvitations: vi.fn(() => () => undefined),
      subscribeSecurityState: vi.fn(() => stops[0]),
      subscribeDirectConversations: vi.fn(listener => { conversationsListener = listener; return stops[1]; }),
      subscribeTimeline: vi.fn(() => stops[2]),
      subscribeDirectTrust: vi.fn((_room: unknown, listener: typeof trustListener) => { trustListener = listener; return stops[3]; }),
      subscribeVerification: vi.fn((_room: unknown, listener: typeof verificationListener) => { verificationListener = listener; return vi.fn(); }),
    } as unknown as MatrixGateway;
    const runtime = { startup: Promise.resolve('ready'), gateway, startSignIn: vi.fn(), logout: vi.fn(), close: vi.fn() } as MatrixRuntime;
    const view = render(<App runtime={runtime} />);
    await waitFor(() => expect(gateway.subscribeDirectConversations).toHaveBeenCalledOnce());
    const first = line();
    conversationsListener([first]);
    await screen.findByRole('heading', { name: '@first:test' });
    await waitFor(() => expect(gateway.subscribeDirectTrust).toHaveBeenCalledOnce());
    await waitFor(() => expect(gateway.subscribeVerification).toHaveBeenCalledOnce());
    trustListener(trust(first));
    const composer = screen.getByLabelText('Message');
    await waitFor(() => expect((composer as HTMLTextAreaElement).disabled).toBe(false));
    fireEvent.change(composer, { target: { value: 'old draft' } });
    verificationListener({ roomId: first.roomId, peerUserId: first.peerUserId, roomEpoch: first.roomEpoch, direction: 'incoming', phase: 'sas-shown', sas: { emojis: [{ emoji: '🐙', label: 'octopus' }], decimals: [123, 456, 789] } });
    await screen.findByText('🐙');
    const changed = line('@second:test', 2);
    conversationsListener([changed]);
    await screen.findByRole('heading', { name: '@second:test' });
    expect(screen.queryByText('🐙')).toBeNull();
    expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe('');
    expect((screen.getByLabelText('Message') as HTMLTextAreaElement).disabled).toBe(true);
    expect(screen.queryByDisplayValue('old draft')).toBeNull();
    view.unmount();
    expect(stops[0]).toHaveBeenCalledOnce();
    expect(stops[1]).toHaveBeenCalledOnce();
    expect(stops[2]).toHaveBeenCalled();
    expect(stops[3]).toHaveBeenCalled();
  });

  it.each([
    ['resolves', (settle: { resolve: () => void; reject: () => void }) => settle.resolve()],
    ['rejects', (settle: { resolve: () => void; reject: () => void }) => settle.reject()],
  ])('keeps a replacement attempt exact when an earlier same-identity send later %s', async (_outcome, settleOld) => {
    let conversationsListener!: (next: readonly DirectConversation[]) => void;
    let trustListener!: (next: DirectTrustState) => void;
    let resolveOld!: () => void;
    let rejectOld!: () => void;
    const oldSend = new Promise<void>((resolve, reject) => { resolveOld = resolve; rejectOld = reject; });
    const sendDirectText = vi.fn()
      .mockImplementationOnce(() => oldSend)
      .mockRejectedValueOnce(new Error('epoch two indeterminate'))
      .mockResolvedValueOnce(undefined);
    const gateway = {
      localUserId: '@self:own.test',
      subscribeDirectInvitations: vi.fn(() => () => undefined),
      subscribeSecurityState: vi.fn(() => () => undefined),
      subscribeDirectConversations: vi.fn(listener => { conversationsListener = listener; return () => undefined; }),
      subscribeTimeline: vi.fn(() => () => undefined),
      subscribeDirectTrust: vi.fn((_room: unknown, listener: typeof trustListener) => { trustListener = listener; return () => undefined; }),
      subscribeVerification: vi.fn(() => () => undefined),
      sendDirectText,
    } as unknown as MatrixGateway;
    const runtime = { startup: Promise.resolve('ready'), gateway, startSignIn: vi.fn(), logout: vi.fn(), close: vi.fn() } as MatrixRuntime;
    render(<App runtime={runtime} />);
    await waitFor(() => expect(gateway.subscribeDirectConversations).toHaveBeenCalledOnce());

    const epochOne = line('@same-peer:test', 1);
    conversationsListener([epochOne]);
    await screen.findByRole('heading', { name: '@same-peer:test' });
    await waitFor(() => expect(gateway.subscribeDirectTrust).toHaveBeenCalledOnce());
    trustListener(trust(epochOne));
    const epochOneComposer = screen.getByLabelText('Message');
    await waitFor(() => expect((epochOneComposer as HTMLTextAreaElement).disabled).toBe(false));
    fireEvent.change(epochOneComposer, { target: { value: 'epoch one text' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(sendDirectText).toHaveBeenCalledOnce());

    // Remove and remount the exact same identity while its first transport is
    // unresolved. The parent deliberately prunes the obsolete reservation.
    conversationsListener([]);
    await waitFor(() => expect(screen.queryByRole('heading', { name: '@same-peer:test' })).toBeNull());
    const epochTwo = line('@same-peer:test', 1);
    conversationsListener([epochTwo]);
    await waitFor(() => expect(gateway.subscribeDirectTrust).toHaveBeenCalledTimes(2));
    trustListener(trust(epochTwo));
    await waitFor(() => expect((screen.getByLabelText('Message') as HTMLTextAreaElement).disabled).toBe(false));
    const epochTwoComposer = screen.getByLabelText('Message');
    fireEvent.change(epochTwoComposer, { target: { value: 'epoch two text' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await screen.findByRole('button', { name: 'Try again' });
    expect((epochTwoComposer as HTMLTextAreaElement).disabled).toBe(true);

    settleOld({ resolve: resolveOld, reject: rejectOld });
    await waitFor(() => expect((screen.getByRole('button', { name: 'Try again' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(sendDirectText).toHaveBeenCalledTimes(3));
    expect(sendDirectText.mock.calls[1][0]).toMatchObject({ roomId: epochTwo.roomId, peerUserId: epochTwo.peerUserId, roomEpoch: 1, body: 'epoch two text' });
    expect(sendDirectText.mock.calls[2][0]).toEqual(sendDirectText.mock.calls[1][0]);
    expect(screen.queryByText('epoch-1-transaction')).toBeNull();
    expect(screen.queryByText('epoch-2-transaction')).toBeNull();
  });
});

describe('technical details', () => {
  const observation = { userId: '@self:test' as never, deviceId: 'DEVICE' as never, profileRef: 'a'.repeat(64), crossSigningMasterRef: 'A'.repeat(43) };

  const mountedRuntime = (overrides: Partial<MatrixGateway> = {}) => {
    let conversationsListener!: (next: readonly DirectConversation[]) => void;
    let securityListener!: (next: 'ready' | 'unverified' | 'blocked') => void;
    const gateway = {
      localUserId: '@self:own.test',
      subscribeDirectInvitations: vi.fn(() => () => undefined),
      subscribeSecurityState: vi.fn(listener => { securityListener = listener; return () => undefined; }),
      subscribeDirectConversations: vi.fn(listener => { conversationsListener = listener; return () => undefined; }),
      subscribeTimeline: vi.fn(() => () => undefined),
      subscribeDirectTrust: vi.fn(() => () => undefined),
      subscribeVerification: vi.fn(() => () => undefined),
      observeLocalIdentity: vi.fn().mockResolvedValue(observation),
      ...overrides,
    } as unknown as MatrixGateway;
    return { runtime: { startup: Promise.resolve('ready'), gateway, startSignIn: vi.fn(), logout: vi.fn(), close: vi.fn() } as MatrixRuntime, gateway, publishConversations: (next: readonly DirectConversation[]) => conversationsListener(next), loseSecurity: () => securityListener('blocked'), security: (next: 'ready' | 'unverified') => securityListener(next) };
  };

  it('keeps typed text while readiness is proved again, and locks when the proof does not arrive', async () => {
    const fixture = mountedRuntime(); render(<App runtime={fixture.runtime} />);
    const peer = await screen.findByLabelText('Their chat name') as HTMLInputElement; await waitFor(() => expect(fixture.gateway.subscribeSecurityState).toHaveBeenCalledOnce());
    fireEvent.change(peer, { target: { value: '@peer:test' } });
    vi.useFakeTimers();
    try {
      act(() => { fixture.security('unverified'); fixture.security('ready'); vi.advanceTimersByTime(5_000); });
      expect((screen.getByLabelText('Their chat name') as HTMLInputElement).value).toBe('@peer:test');
      act(() => { fixture.security('unverified'); fixture.security('unverified'); vi.advanceTimersByTime(1_499); }); expect(screen.queryByLabelText('Their chat name')).not.toBeNull();
      act(() => { vi.advanceTimersByTime(1); }); expect(screen.queryByLabelText('Their chat name')).toBeNull();
      act(() => { fixture.security('ready'); }); expect(screen.queryByLabelText('Their chat name')).not.toBeNull();
    } finally { vi.useRealTimers(); }
  });

  it('deliberately reveals exactly the four local references before a room is selected, then conceals them', async () => {
    const fixture = mountedRuntime();
    const view = render(<App runtime={fixture.runtime} />);
    await waitFor(() => expect(fixture.gateway.subscribeDirectConversations).toHaveBeenCalledOnce());
    const show = screen.getByRole('button', { name: 'Show technical details' });
    const privacy = screen.getByText(/Show them only to someone who helps you/);
    expect(show.getAttribute('aria-describedby')).toBe(privacy.id);
    expect(privacy.compareDocumentPosition(show) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect((show as HTMLButtonElement).disabled).toBe(false);
    expect(view.container.textContent).not.toContain(observation.profileRef);
    fireEvent.click(show);
    await screen.findByText(observation.profileRef);
    expect([...view.container.querySelectorAll('dt')].map(reference => reference.textContent)).toEqual(['Account', 'Device', 'Browser profile', 'Cross-signing identity']);
    expect(screen.queryByText('Room reference')).toBeNull();
    expect(fixture.gateway.observeLocalIdentity).toHaveBeenCalledOnce();
    fixture.publishConversations([line()]);
    await screen.findByRole('heading', { name: '@first:test' });
    expect(view.container.textContent).not.toContain(observation.profileRef);
    fireEvent.click(screen.getByRole('button', { name: 'Show technical details' }));
    await screen.findByText('Room reference');
    expect(fixture.gateway.observeLocalIdentity).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: 'Hide technical details' }));
    expect(view.container.textContent).not.toContain(observation.profileRef);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Show technical details' }));
  });

  it('moves focus to the newly rendered hide control after revealing references', async () => {
    const runtime = { gateway: { observeLocalIdentity: vi.fn().mockResolvedValue(observation) } } as unknown as MatrixRuntime;
    render(<TechnicalDetails state="ready" runtime={runtime} />);
    const show = screen.getByRole('button', { name: 'Show technical details' });
    show.focus();
    fireEvent.click(show);
    const hide = await screen.findByRole('button', { name: 'Hide technical details' });
    expect(document.activeElement).toBe(hide);
  });

  it('bidi-isolates selectable Matrix identifiers in conversation navigation', () => {
    render(<ConversationList localUserId={'@self:own.test' as never} conversations={[line('@peer:test')]} selectedRoomId="!shared:test" onSelect={() => undefined} />);
    const peer = screen.getByText('@peer:test');
    expect(peer.tagName).toBe('BDI');
    expect(peer.getAttribute('dir')).toBe('ltr');
    expect(peer.className).toContain('select-text');
  });

  it('suppresses stale observations and automatically conceals on security loss or generic failure', async () => {
    let resolve!: (value: typeof observation) => void;
    const delayed = new Promise<typeof observation>(next => { resolve = next; });
    const fixture = mountedRuntime({ observeLocalIdentity: vi.fn().mockReturnValueOnce(delayed).mockRejectedValueOnce(new Error('private cause')) });
    const view = render(<App runtime={fixture.runtime} />);
    await waitFor(() => expect(fixture.gateway.subscribeDirectConversations).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole('button', { name: 'Show technical details' }));
    fixture.publishConversations([line('@second:test', 2)]);
    await screen.findByRole('heading', { name: '@second:test' });
    resolve(observation);
    await waitFor(() => expect(view.container.textContent).not.toContain(observation.profileRef));
    fireEvent.click(screen.getByRole('button', { name: 'Show technical details' }));
    const failure = await screen.findByText(/technical details could not be shown/);
    expect(failure.textContent).toBe('The technical details could not be shown. Try again.');
    expect(screen.queryByText('private cause')).toBeNull();
  });

  it('synchronously conceals revealed references when ready authority or runtime changes', async () => {
    const gateway = { observeLocalIdentity: vi.fn().mockResolvedValue(observation) } as unknown as MatrixGateway;
    const runtime = { gateway } as MatrixRuntime;
    const view = render(<TechnicalDetails state="ready" runtime={runtime} conversation={line()} />);
    fireEvent.click(view.getByRole('button', { name: 'Show technical details' }));
    await view.findByText(observation.profileRef);
    view.rerender(<TechnicalDetails state="blocked" runtime={runtime} conversation={line()} />);
    expect(view.container.textContent).not.toContain(observation.profileRef);
    view.rerender(<TechnicalDetails state="ready" runtime={runtime} conversation={line()} />);
    fireEvent.click(view.getByRole('button', { name: 'Show technical details' }));
    await view.findByText(observation.profileRef);
    view.rerender(<TechnicalDetails state="ready" runtime={{ gateway } as MatrixRuntime} conversation={line()} />);
    expect(view.container.textContent).not.toContain(observation.profileRef);
  });

  const invitation = { roomId: '!invited:own.test', inviterUserId: '@alex:own.test' } as never;
  const roomRuntime = (gateway: object) => ({ gateway: { localUserId: '@self:own.test', ...gateway } }) as unknown as MatrixRuntime;

  it('joins from an invitation and reports a mismatched answer', async () => {
    const joinDirectConversation = vi.fn().mockResolvedValueOnce({ ...line(), roomId: '!other:own.test' }).mockResolvedValueOnce({ ...line(), roomId: '!invited:own.test' });
    render(<RoomControls state="ready" runtime={roomRuntime({ joinDirectConversation })} invitations={[invitation]} />);
    expect(screen.getByText('@alex').tagName).toBe('BDI');
    fireEvent.click(screen.getByRole('button', { name: 'Join @alex' }));
    await screen.findByText(/could not be joined/);
    fireEvent.click(screen.getByRole('button', { name: 'Join @alex' }));
    await screen.findByText('You joined the conversation.');
    expect(joinDirectConversation).toHaveBeenLastCalledWith({ roomId: '!invited:own.test' });
  });

  it('completes a short chat name and refuses a malformed one and the own one', async () => {
    const createDirectConversation = vi.fn(async () => undefined);
    render(<RoomControls state="ready" runtime={roomRuntime({ createDirectConversation })} />);
    const invite = async (name: string) => { fireEvent.change(screen.getByLabelText('Their chat name'), { target: { value: name } }); fireEvent.click(screen.getByRole('button', { name: 'Invite' })); await act(async () => undefined); };
    for (const name of ['', '@UPPER', '@self', 'self', 'two words']) { await invite(name); expect(screen.getByText('Enter the chat name of one other person.')).not.toBeNull(); }
    expect(createDirectConversation).not.toHaveBeenCalled();
    for (const name of ['alex', ' @alex ', '@alex:own.test']) { await invite(name); expect(createDirectConversation).toHaveBeenLastCalledWith({ peerUserId: '@alex:own.test' }); }
    await invite('@alex:other.test'); expect(createDirectConversation).toHaveBeenLastCalledWith({ peerUserId: '@alex:other.test' });
  });

  it('StrictMode remounts filled and in-flight controls across runtime and security authority replacement', async () => {
    let resolveCreate!: () => void;
    const createDirectConversation = vi.fn(() => new Promise<void>(resolve => { resolveCreate = resolve; }));
    const first = roomRuntime({ createDirectConversation }); const second = roomRuntime({ createDirectConversation: vi.fn() });
    const name = () => screen.getByLabelText('Their chat name') as HTMLInputElement;
    const view = render(<StrictMode><RoomControls state="ready" runtime={first} /></StrictMode>);
    fireEvent.change(name(), { target: { value: 'alex' } });
    fireEvent.click(screen.getByRole('button', { name: 'Invite' }));
    await waitFor(() => expect(createDirectConversation).toHaveBeenCalledOnce());

    view.rerender(<StrictMode><RoomControls state="ready" runtime={second} /></StrictMode>);
    expect(name().value).toBe('');
    expect(screen.getByRole('button', { name: 'Invite' })).not.toHaveProperty('disabled', true);
    resolveCreate();
    await Promise.resolve();
    expect(screen.queryByText('Invitation sent.')).toBeNull();

    fireEvent.change(name(), { target: { value: 'new' } });
    view.rerender(<StrictMode><RoomControls state="blocked" runtime={second} /></StrictMode>);
    expect(screen.queryByLabelText('Their chat name')).toBeNull();
    view.rerender(<StrictMode><RoomControls state="ready" runtime={second} /></StrictMode>);
    expect(name().value).toBe('');
  });

  it('warns before it signs out', async () => {
    const fixture = mountedRuntime(); vi.mocked(fixture.runtime.logout).mockResolvedValue(undefined);
    render(<App runtime={fixture.runtime} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    expect(screen.getByRole('alert').textContent).toContain('deletes your encryption keys');
    fireEvent.click(screen.getByRole('button', { name: 'Stay signed in' }));
    expect(fixture.runtime.logout).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' })); fireEvent.click(screen.getByRole('button', { name: 'Sign out anyway' }));
    await screen.findByRole('heading', { name: 'Sign in to chat' });
    expect(fixture.runtime.logout).toHaveBeenCalledOnce();
  });

  it('offers a reload, not a new sign-in, when chat stops itself', async () => {
    const fixture = mountedRuntime(); render(<App runtime={fixture.runtime} />);
    await screen.findByLabelText('Their chat name');
    act(() => fixture.loseSecurity());
    expect(screen.getByRole('heading', { name: 'Chat stopped' })).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Reload' })).not.toBeNull();
    expect(screen.queryByLabelText('DSA handle')).toBeNull();
  });
});

describe('identity sign-in screen', () => {
  const blocked = () => ({ startup: Promise.resolve('blocked'), gateway: undefined, startSignIn: vi.fn(async () => undefined), logout: vi.fn(), close: vi.fn() }) as unknown as MatrixRuntime;
  const port = (outcome: IdentityOutcome, start = vi.fn(async () => undefined)): IdentitySignInPort => ({ outcome: Promise.resolve(outcome), start });

  it('asks for a DSA handle before the Matrix sign-in and starts the handoff with it', async () => {
    const runtime = blocked(); const start = vi.fn(async () => undefined);
    render(<StrictMode><App runtime={runtime} identity={port('none', start)} /></StrictMode>);
    const button = await screen.findByRole('button', { name: 'Continue with DSA' });
    expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
    fireEvent.click(button);
    expect(await screen.findByText('Enter your DSA handle.')).toBeTruthy();
    expect(start).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('DSA handle'), { target: { value: '  alice.example ' } });
    fireEvent.click(button);
    await waitFor(() => expect(start).toHaveBeenCalledWith('alice.example'));
    expect(runtime.startSignIn).not.toHaveBeenCalled();
  });
  it('continues to the existing Matrix sign-in after an authenticated exchange', async () => {
    const runtime = blocked();
    render(<App runtime={runtime} identity={port('authenticated')} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(runtime.startSignIn).toHaveBeenCalledOnce());
    expect(screen.queryByLabelText('DSA handle')).toBeNull();
  });
  it('says why an account without its keys cannot continue', async () => {
    render(<App runtime={{ ...blocked(), startup: Promise.resolve('recovery-required') } as MatrixRuntime} identity={port('none')} />);
    expect(await screen.findByRole('heading', { name: 'This browser does not have your keys' })).not.toBeNull();
    expect(screen.getByLabelText('DSA handle')).not.toBeNull();
  });
  it('shows only a coarse message when the exchange or the start fails', async () => {
    const start = vi.fn(async () => { throw new Error('detail that must not be shown'); });
    render(<App runtime={blocked()} identity={port('failed', start)} />);
    expect(await screen.findByText('Sign-in could not be completed. Please try again.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('DSA handle'), { target: { value: 'alice.example' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue with DSA' }));
    expect(await screen.findByText('Sign-in could not be started. Please try again.')).toBeTruthy();
    expect(screen.queryByText(/detail that must not be shown/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
  });
});
