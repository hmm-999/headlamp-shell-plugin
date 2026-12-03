import {
  registerPluginSettings,
  registerRoute,
  registerSidebarEntry,
} from '@kinvolk/headlamp-plugin/lib';
import { CallbackPage } from './components/CallbackPage';
import { TerminalsPage } from './components/TerminalsPage';
import { CALLBACK_PATH, PLUGIN_NAME } from './constants';
import { Settings } from './settings';

registerSidebarEntry({
  parent: null,
  name: 'headlamp-terminals',
  label: 'Terminals',
  url: '/terminals',
  icon: 'mdi:console',
});

registerRoute({
  path: '/terminals',
  sidebar: 'headlamp-terminals',
  name: 'Terminals',
  exact: true,
  component: () => <TerminalsPage />,
});

// The identity provider redirects here. It needs neither a cluster in the URL nor a Headlamp
// sign-in: it only hands the code to the terminal tab that is waiting for it.
registerRoute({
  path: CALLBACK_PATH,
  sidebar: null,
  name: 'Terminal sign-in',
  exact: true,
  useClusterURL: false,
  noAuthRequired: true,
  component: () => <CallbackPage />,
});

registerPluginSettings(PLUGIN_NAME, Settings, false);
