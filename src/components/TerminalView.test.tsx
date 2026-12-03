import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Channel } from '../attach';
import { SignInHandoff } from '../signIn';
import { FakeBroadcastHub, fakeStream } from '../testFakes';
import { TerminalView } from './TerminalView';

const mocks = vi.hoisted(() => ({
  stream: vi.fn(),
  remove: vi.fn(),
  post: vi.fn(),
  linkHandlers: [] as ((event: MouseEvent | undefined, uri: string) => void)[],
  terminals: [] as { written: string[]; disposed: boolean; type(data: string): void }[],
}));

vi.mock('@kinvolk/headlamp-plugin/lib', () => ({
  ApiProxy: { stream: mocks.stream, remove: mocks.remove, post: mocks.post },
}));

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 100;
    rows = 30;
    written: string[] = [];
    disposed = false;
    private onDataHandler: (data: string) => void = () => {};
    constructor() {
      mocks.terminals.push(this);
    }
    loadAddon() {}
    onData(handler: (data: string) => void) {
      this.onDataHandler = handler;
    }
    onResize() {}
    open() {}
    focus() {}
    write(text: string) {
      this.written.push(text);
    }
    writeln(text: string) {
      this.written.push(`${text}\r\n`);
    }
    dispose() {
      this.disposed = true;
    }
    /** What a keystroke in xterm does. */
    type(data: string) {
      this.onDataHandler(data);
    }
  },
}));

vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    fit() {}
  },
}));

vi.mock('@xterm/addon-web-links', () => ({
  WebLinksAddon: class {
    constructor(handler: (event: MouseEvent | undefined, uri: string) => void) {
      mocks.linkHandlers.push(handler);
    }
  },
}));

// Obviously fake values.
const ISSUER = 'https://issuer.example.test';
const STATE = 'fake-state-abcdef';
const LINK = `${ISSUER}/oauth2/auth?client_id=kubectl&state=${STATE}`;
const CODE = 'ory_ac_FAKE.code';

function stdinFrames(fake: ReturnType<typeof fakeStream>) {
  return fake
    .sent()
    .filter(([channel]) => channel === Channel.StdIn)
    .map(([, text]) => text);
}

describe('TerminalView', () => {
  let hub: FakeBroadcastHub;
  let callbackTab: ReturnType<FakeBroadcastHub['tab']>;

  function callback(message: unknown) {
    const channel = callbackTab('headlamp-terminal-signin');
    channel.postMessage(message);
    channel.close();
  }

  function renderTerminal(props: { onClose?: () => void } = {}) {
    const fake = fakeStream();
    mocks.stream.mockImplementationOnce(fake.stream);
    const openLink = vi.fn();
    const handoff = new SignInHandoff(hub.tab());
    const view = render(
      <TerminalView
        cluster="main"
        namespace="headlamp-terminals"
        name="headlamp-term-abcde"
        issuerURL={ISSUER}
        handoff={handoff}
        openLink={openLink}
        onClose={props.onClose}
      />
    );
    const clickLink = mocks.linkHandlers[mocks.linkHandlers.length - 1];
    const xterm = mocks.terminals[mocks.terminals.length - 1];
    return { fake, openLink, handoff, view, clickLink, xterm };
  }

  beforeEach(() => {
    hub = new FakeBroadcastHub();
    callbackTab = hub.tab();
    mocks.linkHandlers.length = 0;
    mocks.terminals.length = 0;
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('attaches as the user through the API proxy and says to press Enter', () => {
    const { fake, xterm } = renderTerminal();

    expect(fake.stream).toHaveBeenCalledTimes(1);
    expect(fake.stream.mock.calls[0][0]).toBe(
      '/api/v1/namespaces/headlamp-terminals/pods/headlamp-term-abcde/attach?container=shell&stdin=1&stdout=1&stderr=1&tty=1'
    );
    expect(xterm.written).toContain('Press Enter if no prompt appears.\r\n');

    xterm.type('k');
    expect(stdinFrames(fake)).toEqual(['k']);
  });

  describe('P4 hand-off in the terminal tab', () => {
    it('clicking the sign-in link waits, opens it, then types the code and Enter once', () => {
      const { fake, openLink, clickLink, handoff } = renderTerminal();

      act(() => clickLink(undefined, LINK));
      expect(openLink).toHaveBeenCalledWith(LINK);
      expect(handoff.isWaiting).toBe(true);
      expect(screen.getByText('Waiting for sign-in in the other tab.')).toBeTruthy();

      act(() => callback({ code: CODE, state: STATE }));
      act(() => callback({ code: CODE, state: STATE }));

      expect(stdinFrames(fake)).toEqual([`${CODE}\r`]);
      expect(handoff.isWaiting).toBe(false);
      expect(screen.queryByText('Waiting for sign-in in the other tab.')).toBeNull();
    });

    it('a terminal in a tab that is not waiting types nothing', () => {
      const waiting = renderTerminal();
      const idle = renderTerminal();

      act(() => waiting.clickLink(undefined, LINK));
      act(() => callback({ code: CODE, state: STATE }));

      expect(stdinFrames(waiting.fake)).toEqual([`${CODE}\r`]);
      expect(stdinFrames(idle.fake)).toEqual([]);
    });

    it('another link opens without waiting, and a later result types nothing', () => {
      const { fake, openLink, clickLink, handoff } = renderTerminal();

      act(() => clickLink(undefined, 'https://docs.example.test/?state=' + STATE));
      act(() => callback({ code: CODE, state: STATE }));

      expect(openLink).toHaveBeenCalledWith('https://docs.example.test/?state=' + STATE);
      expect(handoff.isWaiting).toBe(false);
      expect(stdinFrames(fake)).toEqual([]);
    });

    it('shows a sign-in error in a banner and types nothing', () => {
      const { fake, clickLink } = renderTerminal();

      act(() => clickLink(undefined, LINK));
      act(() => callback({ error: 'access_denied', state: STATE }));

      expect(screen.getByText('Sign-in failed: access_denied')).toBeTruthy();
      expect(stdinFrames(fake)).toEqual([]);
    });
  });

  describe('P5 close only detaches', () => {
    it('unmounting closes the attach stream, sends no exit and deletes nothing', () => {
      const { fake, view, xterm, clickLink, handoff } = renderTerminal();
      act(() => clickLink(undefined, LINK));

      view.unmount();

      expect(fake.connection.cancel).toHaveBeenCalledTimes(1);
      expect(stdinFrames(fake)).toEqual([]);
      expect(fake.sent().some(([, text]) => /exit/.test(text))).toBe(false);
      expect(mocks.remove).not.toHaveBeenCalled();
      expect(mocks.post).not.toHaveBeenCalled();
      expect(xterm.disposed).toBe(true);
      // A sign-in result after closing is not typed anywhere.
      expect(handoff.isWaiting).toBe(false);
    });

    it('the Close button only asks to close the view', () => {
      const onClose = vi.fn();
      const { fake } = renderTerminal({ onClose });

      fireEvent.click(screen.getByRole('button', { name: 'Close' }));

      expect(onClose).toHaveBeenCalledTimes(1);
      expect(stdinFrames(fake)).toEqual([]);
      expect(mocks.remove).not.toHaveBeenCalled();
    });
  });
});
