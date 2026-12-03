import { cleanup, render, screen } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeBroadcastHub } from '../testFakes';
import { CallbackPage } from './CallbackPage';

// Obviously fake values.
const CODE = 'ory_ac_FAKE-callback.code';
const STATE = 'fake-state-0987654321';

function fakeWindow(search: string) {
  const win = {
    location: { pathname: '/terminal-callback', search, hash: '' },
    history: {
      state: null,
      replaceState: vi.fn(() => {
        win.location.search = '';
      }),
    },
    close: vi.fn(),
  };
  return win;
}

describe('P3 callback page', () => {
  let hub: FakeBroadcastHub;
  let consoleSpies: ReturnType<typeof vi.spyOn>[];
  let setItem: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    hub = new FakeBroadcastHub();
    localStorage.clear();
    sessionStorage.clear();
    consoleSpies = (['log', 'info', 'warn', 'error', 'debug', 'trace'] as const).map(method =>
      vi.spyOn(console, method)
    );
    setItem = vi.spyOn(Storage.prototype, 'setItem');
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  function expectCodeNeverLeaked(container: HTMLElement) {
    expect(container.textContent).not.toContain(CODE);
    expect(document.body.innerHTML).not.toContain(CODE);
    for (const spy of consoleSpies) {
      expect(spy).not.toHaveBeenCalled();
    }
    expect(setItem).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    expect(document.cookie).not.toContain(CODE);
  }

  it('hands over the code, clears the query string, says so and tries to close', () => {
    const win = fakeWindow(`?code=${CODE}&state=${STATE}`);

    const { container } = render(
      <React.StrictMode>
        <CallbackPage win={win} openChannel={hub.tab()} />
      </React.StrictMode>
    );

    expect(screen.getByText('Signed in. You can close this tab.')).toBeTruthy();
    expect(hub.posted).toEqual([
      { name: 'headlamp-terminal-signin', message: { code: CODE, state: STATE } },
    ]);
    expect(win.history.replaceState).toHaveBeenCalledWith(null, '', '/terminal-callback');
    expect(win.close).toHaveBeenCalledTimes(1);
    expectCodeNeverLeaked(container);
  });

  it('shows an error from the identity provider and does not close', () => {
    const win = fakeWindow(`?error=access_denied&state=${STATE}`);

    const { container } = render(<CallbackPage win={win} openChannel={hub.tab()} />);

    expect(screen.getByText('Sign-in failed: access_denied. You can close this tab.')).toBeTruthy();
    expect(hub.posted).toEqual([
      {
        name: 'headlamp-terminal-signin',
        message: { error: 'access_denied', errorDescription: undefined, state: STATE },
      },
    ]);
    expect(win.history.replaceState).toHaveBeenCalledTimes(1);
    expect(win.close).not.toHaveBeenCalled();
    expectCodeNeverLeaked(container);
  });

  it('says there is nothing to hand over when opened without a result', () => {
    const win = fakeWindow('');

    render(<CallbackPage win={win} openChannel={hub.tab()} />);

    expect(screen.getByText('There is no sign-in to hand to a terminal here.')).toBeTruthy();
    expect(hub.posted).toEqual([]);
    expect(win.close).not.toHaveBeenCalled();
  });
});
