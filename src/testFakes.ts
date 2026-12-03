// Stand-ins for the browser and Headlamp APIs the plugin uses, shared by the tests.
import { vi } from 'vitest';
import { Channel, StreamFunction } from './attach';
import { SignInChannel, SignInChannelFactory } from './signIn';

/** A stand-in for Headlamp's ApiProxy.stream whose socket is open. */
export function fakeStream() {
  const socket = { readyState: 1, send: vi.fn() };
  const connection = { cancel: vi.fn(), getSocket: vi.fn(() => socket as unknown as WebSocket) };
  let receive: (data: ArrayBuffer | string) => void = () => {};
  let fail: () => void = () => {};
  const stream = vi.fn(((_url, cb, args) => {
    receive = cb;
    fail = args.failCb ?? (() => {});
    return connection;
  }) as StreamFunction);
  const decoder = new TextDecoder();
  return {
    stream,
    socket,
    connection,
    /** Frames the session sent, decoded as [channel, text]. */
    sent: (): [number, string][] =>
      socket.send.mock.calls.map(([bytes]: [Uint8Array]) => [
        bytes[0],
        decoder.decode(bytes.subarray(1)),
      ]),
    /** Delivers output from the shell. */
    output(channel: Channel, text: string) {
      const bytes = new TextEncoder().encode(text);
      receive(new Uint8Array([channel, ...bytes]).buffer);
    },
    /** Drops the connection. */
    fail: () => fail(),
  };
}

/**
 * An in-memory stand-in for BroadcastChannel, for tests. Each browser tab gets its own factory
 * from `tab()`; a message posted in one tab reaches open channels of the same name in the other
 * tabs, as with a real BroadcastChannel, but not the sender.
 */
export class FakeBroadcastHub {
  readonly posted: { name: string; message: unknown }[] = [];
  readonly opened: string[] = [];
  private readonly channels = new Set<FakeChannel>();

  tab(): SignInChannelFactory {
    return name => {
      this.opened.push(name);
      const channel = new FakeChannel(name, this);
      this.channels.add(channel);
      return channel;
    };
  }

  /** Delivers a message as if another tab had posted it. */
  deliver(name: string, message: unknown, from?: FakeChannel) {
    for (const channel of [...this.channels]) {
      if (channel !== from && channel.name === name && !channel.closed) {
        channel.onmessage?.({ data: structuredClone(message) });
      }
    }
  }

  /** Channels currently open. */
  get openCount() {
    return [...this.channels].filter(channel => !channel.closed).length;
  }

  remove(channel: FakeChannel) {
    this.channels.delete(channel);
  }
}

export class FakeChannel implements SignInChannel {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  closed = false;

  constructor(readonly name: string, private readonly hub: FakeBroadcastHub) {}

  postMessage(message: unknown) {
    if (this.closed) {
      throw new Error('channel is closed');
    }
    this.hub.posted.push({ name: this.name, message: structuredClone(message) });
    this.hub.deliver(this.name, message, this);
  }

  close() {
    this.closed = true;
    this.hub.remove(this);
  }
}
