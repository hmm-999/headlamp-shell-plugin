import { SIGNIN_CHANNEL } from './constants';

/**
 * What the callback page posts on the sign-in channel: the authorization code, or the error
 * the identity provider returned. `state` is the one kubelogin put in the sign-in link, so the
 * terminal that opened the link can tell its own result from another one.
 */
export interface SignInMessage {
  code?: string;
  error?: string;
  errorDescription?: string;
  state?: string;
}

/** The parts of BroadcastChannel this plugin uses. */
export interface SignInChannel {
  postMessage(message: unknown): void;
  close(): void;
  onmessage: ((event: { data: unknown }) => void) | null;
}

/** Opens a channel by name. The default opens a same-origin BroadcastChannel. */
export type SignInChannelFactory = (name: string) => SignInChannel;

export const openBroadcastChannel: SignInChannelFactory = name =>
  new BroadcastChannel(name) as unknown as SignInChannel;

/**
 * Characters an authorization code may have before a terminal types it. Hydra's codes are
 * base64url with dots. Anything else, a newline in particular, could run as a shell command once
 * kubelogin has read its line, so it is refused rather than typed.
 */
const CODE_PATTERN = /^[A-Za-z0-9._~-]{1,2048}$/;

/** Reports whether a value is safe to type as an authorization code. */
export function isTypableCode(code: unknown): code is string {
  return typeof code === 'string' && CODE_PATTERN.test(code);
}

/** Keeps a provider error short and printable before it is shown. */
export function describeSignInError(error: string, description?: string) {
  const clean = (text: string) =>
    text
      .replace(/[^\x20-\x7e]/g, ' ')
      .trim()
      .slice(0, 200);
  const message = clean(error) || 'unknown_error';
  const detail = description ? clean(description) : '';
  return detail ? `${message}: ${detail}` : message;
}

export type CallbackOutcome =
  | { status: 'signed-in' }
  | { status: 'failed'; error: string }
  | { status: 'nothing' };

/** The parts of `window` the callback page reads and changes. */
export interface CallbackWindow {
  location: { pathname: string; search: string; hash: string };
  history: { state: unknown; replaceState(data: unknown, unused: string, url?: string): void };
}

/**
 * Handles a visit to the callback page. Reads `code`, `state` and `error` from the query string,
 * removes the query string from the address bar, and posts the result on the sign-in channel for
 * the terminal tab that opened the sign-in link. The code is never logged, stored or returned.
 */
export function handleSignInCallback(
  win: CallbackWindow,
  openChannel: SignInChannelFactory = openBroadcastChannel
): CallbackOutcome {
  const params = new URLSearchParams(win.location.search);
  if (win.location.search) {
    win.history.replaceState(win.history.state, '', win.location.pathname + win.location.hash);
  }

  const state = params.get('state') ?? undefined;
  const error = params.get('error');
  const code = params.get('code');

  let message: SignInMessage;
  let outcome: CallbackOutcome;
  if (error !== null) {
    const errorDescription = params.get('error_description') ?? undefined;
    message = { error, errorDescription, state };
    outcome = { status: 'failed', error: describeSignInError(error, errorDescription) };
  } else if (code !== null && isTypableCode(code)) {
    message = { code, state };
    outcome = { status: 'signed-in' };
  } else if (code !== null) {
    const errorDescription = 'The sign-in code has unexpected characters.';
    message = { error: 'invalid_request', errorDescription, state };
    outcome = { status: 'failed', error: describeSignInError('invalid_request', errorDescription) };
  } else {
    return { status: 'nothing' };
  }

  const channel = openChannel(SIGNIN_CHANNEL);
  try {
    channel.postMessage(message);
  } finally {
    channel.close();
  }
  return outcome;
}

/**
 * Reports whether a link points at the identity provider: same origin as the issuer URL, and a
 * path under the issuer's path. A plain string prefix would also match a look-alike host such as
 * `https://id.example.com.attacker.test`.
 */
export function isIssuerLink(link: string, issuerURL: string): boolean {
  let target: URL;
  let issuer: URL;
  try {
    target = new URL(link);
    issuer = new URL(issuerURL);
  } catch {
    return false;
  }
  if (target.origin !== issuer.origin) {
    return false;
  }
  const base = issuer.pathname.replace(/\/+$/, '');
  return base === '' || target.pathname === base || target.pathname.startsWith(`${base}/`);
}

/** What a waiting terminal does with the sign-in result. */
export interface SignInWaiter {
  /** Types text into the terminal's stdin. */
  type(text: string): void;
  /** Shows a sign-in error to the user. */
  showError(message: string): void;
}

/**
 * The hand-off on the terminal side, one per browser tab.
 *
 * When the user clicks the sign-in link in a terminal, that terminal waits: the tab listens on the
 * sign-in channel until a result for the link's `state` arrives, then types the code and Enter
 * into that terminal, once, and stops waiting. A newer click replaces an older wait. A tab that is
 * not waiting does not listen, so it types nothing.
 */
export class SignInHandoff {
  private waiting: { state: string | null; waiter: SignInWaiter } | null = null;
  private channel: SignInChannel | null = null;

  constructor(private readonly openChannel: SignInChannelFactory = openBroadcastChannel) {}

  /**
   * Waits for the result of the sign-in that `link` starts. Returns a function that stops
   * waiting, for example when the terminal closes.
   */
  wait(link: string, waiter: SignInWaiter): () => void {
    this.waiting = { state: stateOf(link), waiter };
    if (!this.channel) {
      this.channel = this.openChannel(SIGNIN_CHANNEL);
      this.channel.onmessage = event => this.receive(event.data);
    }
    return () => {
      if (this.waiting?.waiter === waiter) {
        this.stop();
      }
    };
  }

  /** Whether a terminal in this tab is waiting for a sign-in result. */
  get isWaiting() {
    return this.waiting !== null;
  }

  /** Acts on a message from the sign-in channel. */
  receive(data: unknown) {
    const waiting = this.waiting;
    if (!waiting || typeof data !== 'object' || data === null) {
      return;
    }
    const message = data as SignInMessage;
    if (waiting.state !== null && message.state !== waiting.state) {
      return;
    }
    if (typeof message.error === 'string') {
      this.stop();
      waiting.waiter.showError(
        describeSignInError(
          message.error,
          typeof message.errorDescription === 'string' ? message.errorDescription : undefined
        )
      );
      return;
    }
    if (isTypableCode(message.code)) {
      this.stop();
      waiting.waiter.type(`${message.code}\r`);
    }
  }

  private stop() {
    this.waiting = null;
    if (this.channel) {
      this.channel.onmessage = null;
      this.channel.close();
      this.channel = null;
    }
  }
}

function stateOf(link: string): string | null {
  try {
    return new URL(link).searchParams.get('state');
  } catch {
    return null;
  }
}
