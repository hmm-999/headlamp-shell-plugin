import { TERMINAL_CONTAINER } from './constants';

/** Channels of the Kubernetes remote command protocol. */
export enum Channel {
  StdIn = 0,
  StdOut = 1,
  StdErr = 2,
  Error = 3,
  Resize = 4,
}

/** WebSocket subprotocols to offer for attach, newest first. */
export const ATTACH_PROTOCOLS = [
  'v4.channel.k8s.io',
  'v3.channel.k8s.io',
  'v2.channel.k8s.io',
  'channel.k8s.io',
];

/** API path that attaches to a terminal's shell, like `kubectl attach -it`. */
export function attachPath(namespace: string, name: string) {
  return (
    `/api/v1/namespaces/${encodeURIComponent(namespace)}/pods/${encodeURIComponent(name)}` +
    `/attach?container=${TERMINAL_CONTAINER}&stdin=1&stdout=1&stderr=1&tty=1`
  );
}

/** The parts of Headlamp's `ApiProxy.stream` the session uses. */
export type StreamFunction = (
  url: string,
  cb: (data: any) => void,
  args: {
    cluster?: string;
    isJson?: boolean;
    additionalProtocols?: string[];
    failCb?: () => void;
  }
) => { cancel: () => void; getSocket: () => WebSocket | null };

export interface AttachHandlers {
  /** Output from the shell. */
  onOutput(text: string): void;
  /** The shell has exited, for example after `exit`. */
  onExit(): void;
  /** The API server reported an error, with its message. */
  onError(message: string): void;
  /** The connection closed without the shell exiting. */
  onDisconnect(): void;
}

const encoder = new TextEncoder();
const SOCKET_OPEN = 1;

/**
 * One attach connection to a terminal's shell through Headlamp's API proxy.
 *
 * `close` only closes the connection. The shell keeps running, so the terminal can be opened
 * again later; nothing here sends `exit` or deletes the Pod.
 */
export class AttachSession {
  private readonly connection: ReturnType<StreamFunction>;
  private readonly decoders = new Map<Channel, TextDecoder>();
  private closed = false;
  private size: { cols: number; rows: number } | null = null;
  private sentSize: string | null = null;
  private waitForOpen: ReturnType<typeof setInterval> | null = null;

  constructor(
    stream: StreamFunction,
    cluster: string,
    namespace: string,
    name: string,
    private readonly handlers: AttachHandlers
  ) {
    this.connection = stream(attachPath(namespace, name), data => this.receive(data), {
      cluster,
      isJson: false,
      additionalProtocols: ATTACH_PROTOCOLS,
      // Passing failCb also turns off the stream's automatic reconnection.
      failCb: () => this.fail(),
    });
    this.sendSizeWhenOpen();
  }

  /** Writes text to the shell's stdin. */
  sendStdin(text: string) {
    this.send(Channel.StdIn, text);
  }

  /** Tells the shell the terminal's size. */
  resize(cols: number, rows: number) {
    this.size = { cols, rows };
    this.sendSize();
  }

  /** Detaches from the shell. It keeps running. */
  close() {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.stopWaitingForOpen();
    this.connection.cancel();
  }

  private send(channel: Channel, text: string): boolean {
    const socket = this.closed ? null : this.connection.getSocket();
    if (!socket || socket.readyState !== SOCKET_OPEN) {
      return false;
    }
    socket.send(new Uint8Array([channel, ...encoder.encode(text)]));
    return true;
  }

  private sendSize() {
    if (!this.size) {
      return;
    }
    const message = JSON.stringify({ Width: this.size.cols, Height: this.size.rows });
    if (message !== this.sentSize && this.send(Channel.Resize, message)) {
      this.sentSize = message;
    }
  }

  // Headlamp's stream opens the socket asynchronously, so poll briefly for it, then send the
  // size as soon as it is open. Without this the shell would keep the default 80x24 until the
  // terminal is resized.
  private sendSizeWhenOpen() {
    let attempts = 0;
    this.waitForOpen = setInterval(() => {
      attempts += 1;
      const socket = this.connection.getSocket();
      if (this.closed || attempts > 200) {
        this.stopWaitingForOpen();
      } else if (socket && socket.readyState === SOCKET_OPEN) {
        this.stopWaitingForOpen();
        this.sendSize();
      }
    }, 50);
  }

  private stopWaitingForOpen() {
    if (this.waitForOpen !== null) {
      clearInterval(this.waitForOpen);
      this.waitForOpen = null;
    }
  }

  private receive(data: ArrayBuffer | string) {
    if (this.closed || typeof data === 'string' || data.byteLength === 0) {
      return;
    }
    const bytes = new Uint8Array(data);
    const channel = bytes[0] as Channel;
    const payload = bytes.subarray(1);

    if (channel === Channel.StdOut || channel === Channel.StdErr) {
      // Data may be split inside a UTF-8 sequence, so each channel keeps its own decoder.
      let decoder = this.decoders.get(channel);
      if (!decoder) {
        decoder = new TextDecoder('utf-8');
        this.decoders.set(channel, decoder);
      }
      this.handlers.onOutput(decoder.decode(payload, { stream: true }));
      // The first output proves the socket is open.
      this.sendSize();
    } else if (channel === Channel.Error) {
      this.receiveStatus(new TextDecoder('utf-8').decode(payload));
    }
  }

  // On the error channel, the API server sends a Status once the attach ends.
  private receiveStatus(text: string) {
    let status: { status?: string; message?: string } | null = null;
    try {
      status = JSON.parse(text);
    } catch {
      // Older protocols send the message as plain text.
    }
    if (status?.status === 'Success') {
      this.handlers.onExit();
      this.close();
      return;
    }
    this.handlers.onError(status?.message?.trim() || text.trim() || 'Unknown error');
  }

  private fail() {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.stopWaitingForOpen();
    this.handlers.onDisconnect();
  }
}
