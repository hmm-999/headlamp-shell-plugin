import { DEFAULT_TERMINAL_NAMESPACE } from './constants';

/** The cluster-side settings, from the terminal ConfigMap. */
export interface TerminalConfig {
  image: string;
  issuerURL: string;
  clientID: string;
  redirectURL: string;
}

/** Keys the terminal ConfigMap must have. */
export const TERMINAL_CONFIG_KEYS: (keyof TerminalConfig)[] = [
  'image',
  'issuerURL',
  'clientID',
  'redirectURL',
];

/**
 * Reads the terminal settings from the ConfigMap's data. Returns the settings, or the keys that
 * are missing or empty. The issuer URL must be an https URL, because the terminal uses it to
 * recognise the sign-in link.
 */
export function parseTerminalConfig(
  data: Record<string, string> | undefined | null
): { config: TerminalConfig; problems: [] } | { config: null; problems: string[] } {
  const problems = TERMINAL_CONFIG_KEYS.filter(key => !data?.[key]?.trim()).map(
    key => `missing ${key}`
  );
  if (problems.length === 0 && !isHttpsURL(data!.issuerURL.trim())) {
    problems.push('issuerURL is not an https URL');
  }
  if (problems.length > 0) {
    return { config: null, problems };
  }
  return {
    config: {
      image: data!.image.trim(),
      issuerURL: data!.issuerURL.trim(),
      clientID: data!.clientID.trim(),
      redirectURL: data!.redirectURL.trim(),
    },
    problems: [],
  };
}

function isHttpsURL(value: string) {
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

/** The plugin settings, stored in the browser by Headlamp's ConfigStore. */
export interface PluginSettings {
  /** Terminal namespace for each cluster, by cluster name. */
  namespaces?: Record<string, string>;
}

/** Returns the terminal namespace for a cluster, from the plugin settings. */
export function terminalNamespace(settings: PluginSettings | undefined | null, cluster: string) {
  return settings?.namespaces?.[cluster]?.trim() || DEFAULT_TERMINAL_NAMESPACE;
}
