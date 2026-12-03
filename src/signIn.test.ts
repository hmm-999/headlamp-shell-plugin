import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CallbackWindow,
  describeSignInError,
  handleSignInCallback,
  isIssuerLink,
  SignInHandoff,
  SignInWaiter,
} from './signIn';
import { FakeBroadcastHub } from './testFakes';

// Obviously fake values.
const CODE = 'ory_ac_FAKE-code_for.tests~only';
const STATE = 'fake-state-1234567890';
const ISSUER = 'https://issuer.example.test';
const LINK = `${ISSUER}/oauth2/auth?client_id=kubectl&response_type=code&state=${STATE}`;

function fakeWindow(search: string, hash = ''): CallbackWindow & { urls: (string | undefined)[] } {
  const win = {
    urls: [] as (string | undefined)[],
    location: { pathname: '/terminal-callback', search, hash },
    history: {
      state: { idx: 3 },
      replaceState: vi.fn((_data: unknown, _unused: string, url?: string) => {
        win.urls.push(url);
        win.location.search = '';
      }),
    },
  };
  return win;
}

/** Spies on every way the code could leak out of the callback page. */
function watchForLeaks() {
  const consoleSpies = (['log', 'info', 'warn', 'error', 'debug', 'trace'] as const).map(method =>
    vi.spyOn(console, method).mockImplementation(() => {})
  );
  const setItem = vi.spyOn(Storage.prototype, 'setItem');
  return {
    expectNoLeak() {
      for (const spy of consoleSpies) {
        expect(spy).not.toHaveBeenCalled();
      }
      expect(setItem).not.toHaveBeenCalled();
      expect(localStorage.length).toBe(0);
      expect(sessionStorage.length).toBe(0);
      expect(document.cookie).not.toContain(CODE);
    },
  };
}

describe('P3 callback page: handleSignInCallback', () => {
  let hub: FakeBroadcastHub;
  let otherTab: { received: unknown[] };

  beforeEach(() => {
    hub = new FakeBroadcastHub();
    // Another tab listening on the sign-in channel, to see what is broadcast.
    otherTab = { received: [] };
    const channel = hub.tab()('headlamp-terminal-signin');
    channel.onmessage = event => otherTab.received.push(event.data);
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('posts the code and state only on headlamp-terminal-signin, then closes the channel', () => {
    const leaks = watchForLeaks();
    const win = fakeWindow(`?code=${CODE}&state=${STATE}&scope=openid`);

    const outcome = handleSignInCallback(win, hub.tab());

    expect(outcome).toEqual({ status: 'signed-in' });
    expect(hub.posted).toEqual([
      { name: 'headlamp-terminal-signin', message: { code: CODE, state: STATE } },
    ]);
    expect(otherTab.received).toEqual([{ code: CODE, state: STATE }]);
    // Only the listener above remains open.
    expect(hub.openCount).toBe(1);
    // The outcome carries no code.
    expect(JSON.stringify(outcome)).not.toContain(CODE);
    leaks.expectNoLeak();
  });

  it('clears the query string from the address bar, keeping path, hash and history state', () => {
    const win = fakeWindow(`?code=${CODE}&state=${STATE}`, '#top');

    handleSignInCallback(win, hub.tab());

    expect(win.history.replaceState).toHaveBeenCalledTimes(1);
    expect(win.history.replaceState).toHaveBeenCalledWith({ idx: 3 }, '', '/terminal-callback#top');
    expect(win.urls.join()).not.toContain(CODE);
  });

  it('clears the query string before posting', () => {
    const order: string[] = [];
    const win = fakeWindow(`?code=${CODE}&state=${STATE}`);
    win.history.replaceState = vi.fn(() => {
      order.push('replaceState');
    });
    const factory = hub.tab();
    handleSignInCallback(win, name => {
      order.push('open');
      return factory(name);
    });
    expect(order).toEqual(['replaceState', 'open']);
  });

  it('posts an error instead of a code, and never a code alongside it', () => {
    const leaks = watchForLeaks();
    const win = fakeWindow(
      `?error=access_denied&error_description=The+user+said+no&state=${STATE}&code=${CODE}`
    );

    const outcome = handleSignInCallback(win, hub.tab());

    expect(outcome).toEqual({ status: 'failed', error: 'access_denied: The user said no' });
    expect(otherTab.received).toEqual([
      { error: 'access_denied', errorDescription: 'The user said no', state: STATE },
    ]);
    expect(JSON.stringify(hub.posted)).not.toContain(CODE);
    expect(win.history.replaceState).toHaveBeenCalledTimes(1);
    leaks.expectNoLeak();
  });

  it('refuses a code with characters a shell could act on', () => {
    const win = fakeWindow(`?code=${encodeURIComponent('abc\nrm -rf ~\n')}&state=${STATE}`);

    const outcome = handleSignInCallback(win, hub.tab());

    expect(outcome.status).toBe('failed');
    expect(otherTab.received).toEqual([
      {
        error: 'invalid_request',
        errorDescription: 'The sign-in code has unexpected characters.',
        state: STATE,
      },
    ]);
    expect(JSON.stringify(hub.posted)).not.toContain('rm -rf');
  });

  it('posts nothing and leaves the address bar alone without a query string', () => {
    const win = fakeWindow('');

    expect(handleSignInCallback(win, hub.tab())).toEqual({ status: 'nothing' });
    expect(hub.posted).toEqual([]);
    expect(win.history.replaceState).not.toHaveBeenCalled();
  });

  it('posts nothing for a query string without code or error, but still clears it', () => {
    const win = fakeWindow('?foo=bar');

    expect(handleSignInCallback(win, hub.tab())).toEqual({ status: 'nothing' });
    expect(hub.posted).toEqual([]);
    expect(win.history.replaceState).toHaveBeenCalledTimes(1);
  });
});

describe('describeSignInError', () => {
  it('keeps errors short and printable', () => {
    expect(describeSignInError('access_denied')).toBe('access_denied');
    expect(describeSignInError('bad\u0007\nthing', 'x'.repeat(500))).toBe(
      `bad  thing: ${'x'.repeat(200)}`
    );
    expect(describeSignInError('')).toBe('unknown_error');
  });
});

describe('isIssuerLink', () => {
  it('matches links under the issuer only', () => {
    expect(isIssuerLink(LINK, ISSUER)).toBe(true);
    expect(isIssuerLink(LINK, `${ISSUER}/`)).toBe(true);
    expect(isIssuerLink(`${ISSUER}.attacker.test/oauth2/auth`, ISSUER)).toBe(false);
    expect(isIssuerLink('http://issuer.example.test/oauth2/auth', ISSUER)).toBe(false);
    expect(isIssuerLink('https://other.example.test/', ISSUER)).toBe(false);
    expect(isIssuerLink('not a url', ISSUER)).toBe(false);
    expect(
      isIssuerLink('https://idp.example.test/realms/a/auth', 'https://idp.example.test/realms/a')
    ).toBe(true);
    expect(
      isIssuerLink('https://idp.example.test/realms/ab/auth', 'https://idp.example.test/realms/a')
    ).toBe(false);
  });
});

function recordingWaiter() {
  const typed: string[] = [];
  const errors: string[] = [];
  const waiter: SignInWaiter = {
    type: text => typed.push(text),
    showError: message => errors.push(message),
  };
  return { typed, errors, waiter };
}

describe('P4 hand-off: SignInHandoff', () => {
  let hub: FakeBroadcastHub;
  let callbackTab: ReturnType<FakeBroadcastHub['tab']>;

  // What the callback page does in its own tab.
  function callback(message: unknown) {
    const channel = callbackTab('headlamp-terminal-signin');
    channel.postMessage(message);
    channel.close();
  }

  beforeEach(() => {
    hub = new FakeBroadcastHub();
    callbackTab = hub.tab();
  });

  it('a waiting tab types the code followed by Enter, exactly once, then stops waiting', () => {
    const handoff = new SignInHandoff(hub.tab());
    const terminal = recordingWaiter();

    handoff.wait(LINK, terminal.waiter);
    expect(handoff.isWaiting).toBe(true);
    expect(hub.opened).toEqual(['headlamp-terminal-signin']);

    callback({ code: CODE, state: STATE });
    callback({ code: CODE, state: STATE });

    expect(terminal.typed).toEqual([`${CODE}\r`]);
    expect(terminal.errors).toEqual([]);
    expect(handoff.isWaiting).toBe(false);
    // It stopped listening: only the callback tab's channels were ever opened since.
    expect(hub.openCount).toBe(0);
  });

  it('a tab that is not waiting types nothing and does not listen', () => {
    const waitingTab = new SignInHandoff(hub.tab());
    const idleTab = new SignInHandoff(hub.tab());
    const waiting = recordingWaiter();
    const idle = recordingWaiter();

    waitingTab.wait(LINK, waiting.waiter);
    idleTab.receive({ code: CODE, state: STATE });
    callback({ code: CODE, state: STATE });

    expect(waiting.typed).toEqual([`${CODE}\r`]);
    expect(idle.typed).toEqual([]);
    expect(idleTab.isWaiting).toBe(false);
  });

  it('ignores a result for another sign-in and keeps waiting', () => {
    const handoff = new SignInHandoff(hub.tab());
    const terminal = recordingWaiter();
    handoff.wait(LINK, terminal.waiter);

    callback({ code: CODE, state: 'some-other-state' });
    callback({ code: CODE });

    expect(terminal.typed).toEqual([]);
    expect(handoff.isWaiting).toBe(true);

    callback({ code: CODE, state: STATE });
    expect(terminal.typed).toEqual([`${CODE}\r`]);
  });

  it('never types a code with characters a shell could act on', () => {
    const handoff = new SignInHandoff(hub.tab());
    const terminal = recordingWaiter();
    handoff.wait(LINK, terminal.waiter);

    for (const code of ['abc\nid\n', 'abc;id', 'abc id', '$(id)', '', 42, null]) {
      callback({ code, state: STATE });
    }

    expect(terminal.typed).toEqual([]);
    expect(handoff.isWaiting).toBe(true);
  });

  it('on an error, shows it, types nothing and stops waiting', () => {
    const handoff = new SignInHandoff(hub.tab());
    const terminal = recordingWaiter();
    handoff.wait(LINK, terminal.waiter);

    callback({ error: 'access_denied', errorDescription: 'No.', state: STATE });
    callback({ code: CODE, state: STATE });

    expect(terminal.errors).toEqual(['access_denied: No.']);
    expect(terminal.typed).toEqual([]);
    expect(handoff.isWaiting).toBe(false);
  });

  it('a newer click in the tab replaces the older wait', () => {
    const handoff = new SignInHandoff(hub.tab());
    const first = recordingWaiter();
    const second = recordingWaiter();
    handoff.wait(LINK, first.waiter);
    handoff.wait(`${ISSUER}/oauth2/auth?state=second-state`, second.waiter);

    callback({ code: CODE, state: STATE });
    callback({ code: CODE, state: 'second-state' });

    expect(first.typed).toEqual([]);
    expect(second.typed).toEqual([`${CODE}\r`]);
  });

  it('stops waiting when the terminal cancels, for example on close', () => {
    const handoff = new SignInHandoff(hub.tab());
    const terminal = recordingWaiter();
    const cancel = handoff.wait(LINK, terminal.waiter);

    cancel();
    callback({ code: CODE, state: STATE });

    expect(terminal.typed).toEqual([]);
    expect(handoff.isWaiting).toBe(false);
    expect(hub.openCount).toBe(0);
  });
});
