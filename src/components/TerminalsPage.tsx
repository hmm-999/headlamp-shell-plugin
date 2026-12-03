import { Activity, ApiProxy, K8s } from '@kinvolk/headlamp-plugin/lib';
import {
  ConfirmDialog,
  DateLabel,
  Loader,
  SectionBox,
  SimpleTable,
  StatusLabel,
} from '@kinvolk/headlamp-plugin/lib/CommonComponents';
import { Box, Button, Typography } from '@mui/material';
import React from 'react';
import { TERMINAL_CONFIGMAP, TERMINAL_SELECTOR } from '../constants';
import { useSettings } from '../settings';
import { parseTerminalConfig, TerminalConfig, terminalNamespace } from '../terminalConfig';
import { newTerminalName, terminalPod } from '../terminalPod';
import { TerminalView } from './TerminalView';

/** The fields of a Pod the page reads. */
interface PodLike {
  metadata: { name: string; namespace?: string; uid?: string; creationTimestamp?: string };
  status?: {
    phase?: string;
    containerStatuses?: { state?: { waiting?: { reason?: string } } }[];
  };
}

/** Returns the message the API gave for a failed request, such as "forbidden". */
export function apiErrorMessage(error: unknown) {
  const message = (error as { message?: unknown } | null)?.message;
  return typeof message === 'string' && message.trim() ? message.trim() : 'Unknown error';
}

/** Whether the terminal's shell has ended; its Pod is then kept only to be deleted. */
export function isEnded(pod: PodLike) {
  const phase = pod.status?.phase;
  return phase === 'Succeeded' || phase === 'Failed';
}

function statusOf(pod: PodLike): { label: string; status: 'success' | 'warning' | 'error' | '' } {
  const phase = pod.status?.phase ?? 'Unknown';
  if (isEnded(pod)) {
    return { label: `Ended (${phase})`, status: phase === 'Failed' ? 'error' : '' };
  }
  if (phase === 'Running') {
    return { label: 'Running', status: 'success' };
  }
  const waiting = pod.status?.containerStatuses?.[0]?.state?.waiting?.reason;
  return { label: waiting ? `${phase}: ${waiting}` : phase, status: 'warning' };
}

function activityId(cluster: string, namespace: string, name: string) {
  return `headlamp-terminal-${cluster}-${namespace}-${name}`;
}

function openTerminal(cluster: string, namespace: string, name: string, issuerURL: string) {
  const id = activityId(cluster, namespace, name);
  Activity.launch({
    id,
    location: 'full',
    title: `Terminal: ${name}`,
    cluster,
    content: (
      <TerminalView
        cluster={cluster}
        namespace={namespace}
        name={name}
        issuerURL={issuerURL}
        onClose={() => Activity.close(id)}
      />
    ),
  });
}

/** Reads the terminal ConfigMap as the user. */
function useTerminalConfig(cluster: string, namespace: string) {
  const [result, setResult] = React.useState<
    { config: TerminalConfig; problem: null } | { config: null; problem: string } | null
  >(null);

  React.useEffect(() => {
    let cancelled = false;
    setResult(null);
    ApiProxy.clusterRequest(
      `/api/v1/namespaces/${encodeURIComponent(namespace)}/configmaps/${TERMINAL_CONFIGMAP}`,
      { cluster, autoLogoutOnAuthError: false }
    )
      .then((configMap: { data?: Record<string, string> }) => {
        const parsed = parseTerminalConfig(configMap?.data);
        if (!cancelled) {
          setResult(
            parsed.config
              ? { config: parsed.config, problem: null }
              : { config: null, problem: parsed.problems.join(', ') }
          );
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setResult({ config: null, problem: apiErrorMessage(error) });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [cluster, namespace]);

  return result;
}

/** The Terminals page: the user's persistent shells in the current cluster. */
export function TerminalsPage() {
  const cluster = K8s.useCluster();
  const settings = useSettings();
  if (!cluster) {
    return null;
  }
  return <ClusterTerminals cluster={cluster} namespace={terminalNamespace(settings, cluster)} />;
}

function ClusterTerminals({ cluster, namespace }: { cluster: string; namespace: string }) {
  const result = useTerminalConfig(cluster, namespace);

  if (!result) {
    return <Loader title="Loading terminal settings" />;
  }
  if (!result.config) {
    return (
      <SectionBox title="Terminals">
        <Typography>
          Terminals are not set up in namespace <code>{namespace}</code>: ConfigMap{' '}
          <code>{TERMINAL_CONFIGMAP}</code> could not be used ({result.problem}).
        </Typography>
      </SectionBox>
    );
  }
  return <TerminalList cluster={cluster} namespace={namespace} config={result.config} />;
}

function TerminalList(props: { cluster: string; namespace: string; config: TerminalConfig }) {
  const { cluster, namespace, config } = props;
  const { items, errors } = K8s.ResourceClasses.Pod.useList({
    cluster,
    namespace,
    labelSelector: TERMINAL_SELECTOR,
  });
  const pods = (items ?? []) as unknown as PodLike[];
  const [creating, setCreating] = React.useState(false);
  const [pendingOpen, setPendingOpen] = React.useState<string | null>(null);
  const [toDelete, setToDelete] = React.useState<string | null>(null);
  const [message, setMessage] = React.useState<string | null>(null);

  // A new terminal opens once it is Running.
  React.useEffect(() => {
    const pod = pendingOpen ? pods.find(item => item.metadata.name === pendingOpen) : undefined;
    if (!pod) {
      return;
    }
    if (pod.status?.phase === 'Running') {
      setPendingOpen(null);
      openTerminal(cluster, namespace, pod.metadata.name, config.issuerURL);
    } else if (isEnded(pod)) {
      setPendingOpen(null);
      setMessage(`Terminal ${pod.metadata.name} ended before it started.`);
    }
  }, [pods, pendingOpen, cluster, namespace, config.issuerURL]);

  async function create() {
    const name = newTerminalName();
    setCreating(true);
    setMessage(null);
    try {
      await ApiProxy.post(
        `/api/v1/namespaces/${encodeURIComponent(namespace)}/pods`,
        terminalPod(name, namespace, config.image),
        false,
        { cluster }
      );
      setPendingOpen(name);
    } catch (error) {
      setMessage(`Could not create a terminal: ${apiErrorMessage(error)}`);
    } finally {
      setCreating(false);
    }
  }

  async function remove(name: string) {
    setToDelete(null);
    setMessage(null);
    try {
      await ApiProxy.remove(
        `/api/v1/namespaces/${encodeURIComponent(namespace)}/pods/${encodeURIComponent(name)}`,
        { cluster, autoLogoutOnAuthError: false }
      );
      Activity.close(activityId(cluster, namespace, name));
    } catch (error) {
      setMessage(`Could not delete terminal ${name}: ${apiErrorMessage(error)}`);
    }
  }

  return (
    <SectionBox
      title="Terminals"
      subtitle={`Namespace: ${namespace}`}
      headerProps={{
        actions: [
          <Button
            key="new"
            variant="contained"
            onClick={create}
            disabled={creating || !!pendingOpen}
          >
            {creating || pendingOpen ? 'Starting terminal…' : 'New terminal'}
          </Button>,
        ],
      }}
    >
      {message && (
        <Typography color="error" sx={{ mb: 2 }}>
          {message}
        </Typography>
      )}
      <SimpleTable
        columns={[
          { label: 'Name', getter: (pod: PodLike) => pod.metadata.name },
          {
            label: 'Status',
            getter: (pod: PodLike) => {
              const { label, status } = statusOf(pod);
              return <StatusLabel status={status}>{label}</StatusLabel>;
            },
          },
          {
            label: 'Age',
            getter: (pod: PodLike) =>
              pod.metadata.creationTimestamp ? (
                <DateLabel date={pod.metadata.creationTimestamp} format="mini" />
              ) : (
                ''
              ),
          },
          {
            label: 'Actions',
            getter: (pod: PodLike) => (
              <Box sx={{ display: 'flex', gap: 1, justifyContent: 'flex-end' }}>
                {pod.status?.phase === 'Running' && (
                  <Button
                    size="small"
                    onClick={() =>
                      openTerminal(cluster, namespace, pod.metadata.name, config.issuerURL)
                    }
                  >
                    Open
                  </Button>
                )}
                <Button size="small" color="error" onClick={() => setToDelete(pod.metadata.name)}>
                  Delete
                </Button>
              </Box>
            ),
          },
        ]}
        data={pods}
        emptyMessage="No terminals yet."
        errorMessage={errors?.[0] ? apiErrorMessage(errors[0]) : null}
      />
      <ConfirmDialog
        open={toDelete !== null}
        title="Delete terminal"
        description={`Delete terminal ${toDelete}? Its shell and anything in it are lost.`}
        confirmLabel="Delete"
        onConfirm={() => toDelete && remove(toDelete)}
        handleClose={() => setToDelete(null)}
      />
    </SectionBox>
  );
}
