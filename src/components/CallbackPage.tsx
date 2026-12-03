import { Box, Typography } from '@mui/material';
import React from 'react';
import {
  CallbackOutcome,
  CallbackWindow,
  handleSignInCallback,
  openBroadcastChannel,
  SignInChannelFactory,
} from '../signIn';

export interface CallbackPageProps {
  /** Opens the sign-in channel. Tests pass their own. */
  openChannel?: SignInChannelFactory;
  /** The window to read the query string from and close. Tests pass their own. */
  win?: CallbackWindow & { close(): void };
}

/**
 * The page the identity provider redirects to after sign-in. It hands the code to the terminal
 * tab that opened the sign-in link, then tries to close itself. It runs without a cluster and
 * without Headlamp's own sign-in.
 */
export function CallbackPage(props: CallbackPageProps) {
  const { openChannel = openBroadcastChannel, win = window } = props;
  // Handle the visit once, even if React runs the effect twice.
  const handled = React.useRef<CallbackOutcome | null>(null);
  const [outcome, setOutcome] = React.useState<CallbackOutcome | null>(null);

  React.useEffect(() => {
    if (!handled.current) {
      handled.current = handleSignInCallback(win, openChannel);
      if (handled.current.status === 'signed-in') {
        win.close();
      }
    }
    setOutcome(handled.current);
  }, [win, openChannel]);

  let text = '';
  if (outcome?.status === 'signed-in') {
    text = 'Signed in. You can close this tab.';
  } else if (outcome?.status === 'failed') {
    text = `Sign-in failed: ${outcome.error}. You can close this tab.`;
  } else if (outcome?.status === 'nothing') {
    text = 'There is no sign-in to hand to a terminal here.';
  }

  return (
    <Box sx={{ p: 4 }}>
      <Typography variant="h5" component="h1" gutterBottom>
        Terminal sign-in
      </Typography>
      <Typography>{text}</Typography>
    </Box>
  );
}
