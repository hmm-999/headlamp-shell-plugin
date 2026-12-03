import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AttachHandlers, attachPath, AttachSession, Channel } from './attach';
import { fakeStream } from './testFakes';

function handlers(): AttachHandlers & { [K in keyof AttachHandlers]: ReturnType<typeof vi.fn> } {
  return { onOutput: vi.fn(), onExit: vi.fn(), onError: vi.fn(), onDisconnect: vi.fn() };
}

describe('AttachSession', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('attaches to the shell container with stdin and a TTY, without reconnecting', () => {
    const fake = fakeStream();
    new AttachSession(fake.stream, 'main', 'headlamp-terminals', 'headlamp-term-abcde', handlers());

    expect(fake.stream).toHaveBeenCalledTimes(1);
    const [url, , args] = fake.stream.mock.calls[0];
    expect(url).toBe(
      '/api/v1/namespaces/headlamp-terminals/pods/headlamp-term-abcde/attach?container=shell&stdin=1&stdout=1&stderr=1&tty=1'
    );
    expect(url).toBe(attachPath('headlamp-terminals', 'headlamp-term-abcde'));
    expect(args).toMatchObject({ cluster: 'main', isJson: false });
    expect(args.additionalProtocols?.[0]).toBe('v4.channel.k8s.io');
    // A failCb turns off Headlamp's automatic reconnection.
    expect(typeof args.failCb).toBe('function');
  });

  it('sends stdin and the terminal size, and shows output', () => {
    const fake = fakeStream();
    const h = handlers();
    const session = new AttachSession(fake.stream, 'main', 'ns', 'pod', h);

    session.resize(120, 40);
    session.sendStdin('ls\r');
    fake.output(Channel.StdOut, 'file\r\n');

    expect(fake.sent()).toEqual([
      [Channel.Resize, '{"Width":120,"Height":40}'],
      [Channel.StdIn, 'ls\r'],
    ]);
    expect(h.onOutput).toHaveBeenCalledWith('file\r\n');
  });

  it('reports that the shell exited when the API server says Success', () => {
    const fake = fakeStream();
    const h = handlers();
    new AttachSession(fake.stream, 'main', 'ns', 'pod', h);

    fake.output(Channel.Error, '{"metadata":{},"status":"Success"}');

    expect(h.onExit).toHaveBeenCalledTimes(1);
    expect(h.onError).not.toHaveBeenCalled();
  });

  it("shows the API server's error message", () => {
    const fake = fakeStream();
    const h = handlers();
    new AttachSession(fake.stream, 'main', 'ns', 'pod', h);

    fake.output(Channel.Error, '{"status":"Failure","message":"pods \\"pod\\" is forbidden"}');

    expect(h.onError).toHaveBeenCalledWith('pods "pod" is forbidden');
  });
});

describe('P5 close only detaches', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('closes the attach stream, sends nothing to the shell and deletes nothing', () => {
    const fake = fakeStream();
    const session = new AttachSession(fake.stream, 'main', 'ns', 'pod', handlers());
    vi.advanceTimersByTime(100);
    fake.socket.send.mockClear();

    session.close();
    session.close();

    expect(fake.connection.cancel).toHaveBeenCalledTimes(1);
    expect(fake.socket.send).not.toHaveBeenCalled();
    // No other API call: the stream is the only thing the session was given.
    expect(fake.stream).toHaveBeenCalledTimes(1);
  });

  it('sends nothing after closing, so a late keystroke cannot reach the shell', () => {
    const fake = fakeStream();
    const session = new AttachSession(fake.stream, 'main', 'ns', 'pod', handlers());
    session.close();

    session.sendStdin('exit\r');
    session.resize(10, 10);
    vi.advanceTimersByTime(1000);

    expect(fake.socket.send).not.toHaveBeenCalled();
  });

  it('a dropped connection is reported, not retried, and not turned into an exit', () => {
    const fake = fakeStream();
    const h = handlers();
    new AttachSession(fake.stream, 'main', 'ns', 'pod', h);

    fake.fail();

    expect(h.onDisconnect).toHaveBeenCalledTimes(1);
    expect(h.onExit).not.toHaveBeenCalled();
    expect(fake.stream).toHaveBeenCalledTimes(1);
    expect(fake.socket.send).not.toHaveBeenCalled();
  });
});
