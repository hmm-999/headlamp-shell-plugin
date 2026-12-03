import { ConfigStore, K8s } from '@kinvolk/headlamp-plugin/lib';
import { Box, TextField, Typography } from '@mui/material';
import React from 'react';
import { DEFAULT_TERMINAL_NAMESPACE, PLUGIN_NAME } from './constants';
import { PluginSettings } from './terminalConfig';

/** The plugin settings, kept in this browser by Headlamp. */
export const settingsStore = new ConfigStore<PluginSettings>(PLUGIN_NAME);

/** Returns the current plugin settings and re-renders when they change. */
export const useSettings = settingsStore.useConfig();

/** The plugin's settings page: a terminal namespace for each cluster. */
export function Settings() {
  const settings = useSettings();
  const clusters = K8s.useClustersConf();
  const names = Object.keys(clusters ?? {}).sort();

  function setNamespace(cluster: string, namespace: string) {
    settingsStore.update({ namespaces: { ...settings?.namespaces, [cluster]: namespace } });
  }

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, maxWidth: '40rem' }}>
      <Typography>
        The namespace each cluster keeps your terminals in. Leave it empty for{' '}
        <code>{DEFAULT_TERMINAL_NAMESPACE}</code>.
      </Typography>
      {names.length === 0 && <Typography>No clusters are configured.</Typography>}
      {names.map(cluster => (
        <TextField
          key={cluster}
          label={`Terminal namespace: ${cluster}`}
          placeholder={DEFAULT_TERMINAL_NAMESPACE}
          value={settings?.namespaces?.[cluster] ?? ''}
          onChange={event => setNamespace(cluster, event.target.value)}
          size="small"
        />
      ))}
    </Box>
  );
}
