/** The plugin's name, as in package.json. Headlamp keys plugin settings by it. */
export const PLUGIN_NAME = 'headlamp-terminal-plugin';

/** Namespace for a cluster's terminals when the plugin settings name none. */
export const DEFAULT_TERMINAL_NAMESPACE = 'headlamp-terminals';

/** ConfigMap in the terminal namespace that holds the image and sign-in settings. */
export const TERMINAL_CONFIGMAP = 'headlamp-terminal';

/** Label that marks a Pod as a terminal. */
export const TERMINAL_LABEL = 'headlamp.dev/terminal';

/** Label selector for listing terminals. */
export const TERMINAL_SELECTOR = `${TERMINAL_LABEL}=true`;

/** Name of the container that runs the shell. */
export const TERMINAL_CONTAINER = 'shell';

/** BroadcastChannel the callback page hands the sign-in result over on. */
export const SIGNIN_CHANNEL = 'headlamp-terminal-signin';

/** Path of the callback page, without a cluster prefix. */
export const CALLBACK_PATH = '/terminal-callback';
