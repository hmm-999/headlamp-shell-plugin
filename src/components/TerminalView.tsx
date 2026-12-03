import '@xterm/xterm/css/xterm.css';
import { ApiProxy } from '@kinvolk/headlamp-plugin/lib';
import { Alert, Box, Button } from '@mui/material';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Terminal } from '@xterm/xterm';
import React from 'react';
import { AttachSession, StreamFunction } from '../attach';
import { isIssuerLink, SignInHandoff } from '../signIn';
import { signInHandoff } from '../signInHandoff';

export interface TerminalViewProps {
  cluster: string;
  namespace: string;
  /** Name of the terminal Pod. */
  name: string;
  /** Issuer URL from the terminal ConfigMap. Links under it are sign-in links. */
  issuerURL: string;
  /** Closes the view. Only detaches; the shell keeps running. */
  onClose?: () => void;
  /** The tab's sign-in hand-off. Tests pass their own. */
  handoff?: SignInHandoff;
  /** Opens a link in a new tab. Tests pass their own. */
  openLink?: (url: string) => void;
}

type Notice =
  | { kind: 'waiting' }
  | { kind: 'error'; message: string }
  | { kind: 'ended'; message: string }
  | null;

function openInNewTab(url: string) {
  window.open(url, '_blank', 'noopener,noreferrer');
}

/**
 * An attached terminal. Typing goes to the shell's stdin. Clicking the sign-in link that
 * kubelogin prints opens it in a new tab and makes this terminal wait for the code, which the
 * callback page hands back; the terminal then types it, followed by Enter, at kubelogin's prompt.
 *
 * Unmounting or closing only detaches. Nothing here sends `exit` or deletes the Pod.
 */
export function TerminalView(props: TerminalViewProps) {
  const {
    cluster,
    namespace,
    name,
    issuerURL,
    onClose,
    handoff = signInHandoff,
    openLink = openInNewTab,
  } = props;
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const [notice, setNotice] = React.useState<Notice>(null);

  React.useEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }

    const xterm = new Terminal({
      cursorBlink: true,
      scrollback: 10000,
      theme: { background: '#1e1e1e', foreground: '#e0e0e0' },
    });
    const fit = new FitAddon();
    xterm.loadAddon(fit);

    const session = new AttachSession(
      ApiProxy.stream as unknown as StreamFunction,
      cluster,
      namespace,
      name,
      {
        onOutput: text => xterm.write(text),
        onExit: () => setNotice({ kind: 'ended', message: 'The shell has exited.' }),
        onError: message => setNotice({ kind: 'error', message }),
        onDisconnect: () =>
          setNotice({ kind: 'ended', message: 'Disconnected. Close and open the terminal again.' }),
      }
    );

    let stopWaiting: (() => void) | null = null;
    xterm.loadAddon(
      new WebLinksAddon((event, uri) => {
        event?.preventDefault?.();
        if (isIssuerLink(uri, issuerURL)) {
          stopWaiting?.();
          stopWaiting = handoff.wait(uri, {
            type: text => {
              setNotice(null);
              session.sendStdin(text);
            },
            showError: message =>
              setNotice({ kind: 'error', message: `Sign-in failed: ${message}` }),
          });
          setNotice({ kind: 'waiting' });
        }
        openLink(uri);
      })
    );

    xterm.onData(data => session.sendStdin(data));
    xterm.onResize(size => session.resize(size.cols, size.rows));
    xterm.open(container);
    xterm.writeln('Press Enter if no prompt appears.');
    xterm.focus();
    fitTerminal(fit, xterm, session);

    const onWindowResize = () => fitTerminal(fit, xterm, session);
    window.addEventListener('resize', onWindowResize);

    return () => {
      window.removeEventListener('resize', onWindowResize);
      stopWaiting?.();
      session.close();
      xterm.dispose();
    };
  }, [cluster, namespace, name, issuerURL, handoff, openLink]);

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: '20rem' }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, p: 1 }}>
        <Box sx={{ flex: 1 }}>
          {notice?.kind === 'waiting' && (
            <Alert severity="info">Waiting for sign-in in the other tab.</Alert>
          )}
          {notice?.kind === 'error' && <Alert severity="error">{notice.message}</Alert>}
          {notice?.kind === 'ended' && <Alert severity="warning">{notice.message}</Alert>}
        </Box>
        {onClose && (
          <Button variant="outlined" onClick={onClose}>
            Close
          </Button>
        )}
      </Box>
      <Box
        ref={containerRef}
        data-testid="terminal-container"
        sx={{ flex: 1, minHeight: 0, overflow: 'hidden', backgroundColor: '#1e1e1e', p: 1 }}
      />
    </Box>
  );
}

function fitTerminal(fit: FitAddon, xterm: Terminal, session: AttachSession) {
  try {
    fit.fit();
  } catch {
    // The container may not be laid out yet; the next resize fits it.
  }
  session.resize(xterm.cols, xterm.rows);
}
