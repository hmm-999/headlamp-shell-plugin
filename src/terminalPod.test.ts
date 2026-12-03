import { execFileSync, spawnSync } from 'child_process';
import fs from 'fs';
import yaml from 'js-yaml';
import os from 'os';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { newTerminalName, STARTUP_SCRIPT, terminalPod, TOKEN_CACHE_DIR } from './terminalPod';

const IMAGE = 'registry.example.test/terminal:1@sha256:0123456789abcdef';

// Obviously fake sign-in settings. The Pod builder never receives them: they reach the shell
// through the ConfigMap, so the tests below check that none of them appears in the Pod.
const FAKE_ENV = {
  TERMINAL_ISSUER_URL: 'https://issuer.example.test',
  TERMINAL_CLIENT_ID: 'fake-client-id',
  TERMINAL_REDIRECT_URL: 'https://headlamp.example.test/terminal-callback',
};

describe('P1 terminalPod: the Pod builder', () => {
  const pod = terminalPod('headlamp-term-abcde', 'headlamp-terminals', IMAGE);
  const spec = pod.spec;
  const container = spec.containers[0];

  it('is a labelled Pod in the given namespace', () => {
    expect(pod.apiVersion).toBe('v1');
    expect(pod.kind).toBe('Pod');
    expect(pod.metadata).toEqual({
      name: 'headlamp-term-abcde',
      namespace: 'headlamp-terminals',
      labels: {
        'app.kubernetes.io/managed-by': 'headlamp',
        'headlamp.dev/terminal': 'true',
      },
    });
  });

  it('runs one interactive shell that outlives detaching', () => {
    expect(spec.restartPolicy).toBe('Never');
    expect(spec.containers).toHaveLength(1);
    expect(spec.initContainers).toBeUndefined();
    expect(container.name).toBe('shell');
    expect(container.image).toBe(IMAGE);
    expect(container.stdin).toBe(true);
    expect(container.tty).toBe(true);
    expect(container.stdinOnce).toBe(false);
    expect(container.command).toEqual(['/bin/sh', '-c', STARTUP_SCRIPT]);
    expect(container.args).toBeUndefined();
  });

  it('passes the restricted Pod Security Standard', () => {
    expect(spec.securityContext).toEqual({
      runAsNonRoot: true,
      runAsUser: 1000,
      runAsGroup: 1000,
      seccompProfile: { type: 'RuntimeDefault' },
    });
    expect(container.securityContext).toEqual({
      allowPrivilegeEscalation: false,
      capabilities: { drop: ['ALL'] },
    });
    expect(spec.hostNetwork).toBeUndefined();
    expect(spec.hostPID).toBeUndefined();
    expect(spec.hostIPC).toBeUndefined();
  });

  it('has resource requests and limits', () => {
    expect(container.resources).toEqual({
      requests: { cpu: '50m', memory: '64Mi' },
      limits: { cpu: '1', memory: '512Mi' },
    });
  });

  it('has no service-account token and no service links', () => {
    expect(spec.automountServiceAccountToken).toBe(false);
    expect(spec.enableServiceLinks).toBe(false);
    expect(spec.serviceAccountName).toBeUndefined();
    expect(spec.serviceAccount).toBeUndefined();
  });

  it('mounts only a memory-backed /tmp and kube-root-ca.crt, read-only', () => {
    expect(spec.volumes).toEqual([
      { name: 'tmp', emptyDir: { medium: 'Memory', sizeLimit: '64Mi' } },
      { name: 'kube-ca', configMap: { name: 'kube-root-ca.crt' } },
    ]);
    expect(container.volumeMounts).toEqual([
      { name: 'tmp', mountPath: '/tmp' },
      { name: 'kube-ca', mountPath: '/etc/kube-ca', readOnly: true },
    ]);
  });

  it('takes the OIDC settings only by configMapKeyRef', () => {
    expect(container.env).toEqual([
      {
        name: 'TERMINAL_ISSUER_URL',
        valueFrom: { configMapKeyRef: { name: 'headlamp-terminal', key: 'issuerURL' } },
      },
      {
        name: 'TERMINAL_CLIENT_ID',
        valueFrom: { configMapKeyRef: { name: 'headlamp-terminal', key: 'clientID' } },
      },
      {
        name: 'TERMINAL_REDIRECT_URL',
        valueFrom: { configMapKeyRef: { name: 'headlamp-terminal', key: 'redirectURL' } },
      },
    ]);
    for (const env of container.env) {
      expect(env.value).toBeUndefined();
    }
    expect(container.envFrom).toBeUndefined();
  });

  it('holds no credential anywhere', () => {
    const text = JSON.stringify(pod);
    for (const value of Object.values(FAKE_ENV)) {
      expect(text).not.toContain(value);
    }
    // No Secret, projected token, bearer token, password, client secret or refresh token.
    expect(text).not.toMatch(/secret|projected|password|bearer|refresh/i);
    // The only "token" words: the automount switch, and kubelogin's flags in the script.
    const tokens = text.match(/token/gi) ?? [];
    expect(tokens).toEqual(['Token', 'token', 'token']);
    expect(text).toContain('automountServiceAccountToken');
    expect(text).toContain('get-token');
    expect(text).toContain('--token-cache-dir');
  });
});

describe('newTerminalName', () => {
  it('returns a new valid Pod name each time', () => {
    const name = newTerminalName();
    expect(name).toMatch(/^headlamp-term-[a-z0-9]{5}$/);
    expect(newTerminalName()).not.toBe(name);
  });
});

// Runs the startup script with /bin/sh, with /tmp moved to a fresh directory and the final
// `exec /bin/sh` replaced by printing the environment the shell would get.
function runStartupScript(host: string, env: Record<string, string> = FAKE_ENV) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'headlamp-terminal-'));
  const script = STARTUP_SCRIPT.split('/tmp').join(dir).replace(
    'exec /bin/sh',
    'printf "%s\\n" "$KUBECONFIG" "$HOME" "$TERM"'
  );
  const result = spawnSync('/bin/sh', ['-c', script], {
    env: {
      PATH: process.env.PATH,
      KUBERNETES_SERVICE_HOST: host,
      KUBERNETES_SERVICE_PORT: '443',
      ...env,
    },
    encoding: 'utf8',
  });
  return { dir, ...result };
}

describe.skipIf(process.platform === 'win32')('P2 startup script, run with /bin/sh', () => {
  it.each([
    ['IPv4', '10.96.0.1', 'https://10.96.0.1:443'],
    ['IPv6', 'fd00:10:96::1', 'https://[fd00:10:96::1]:443'],
  ])('writes a kubeconfig for one cluster with an %s host', (_family, host, server) => {
    const { dir, status, stdout, stderr } = runStartupScript(host);
    try {
      expect(stderr).toBe('');
      expect(status).toBe(0);
      const kubeconfigPath = path.join(dir, 'kubeconfig');
      expect(fs.statSync(kubeconfigPath).mode & 0o777).toBe(0o600);
      expect(stdout.trim().split('\n')).toEqual([kubeconfigPath, dir, 'xterm-256color']);

      const kubeconfig = yaml.load(fs.readFileSync(kubeconfigPath, 'utf8')) as any;
      expect(kubeconfig.clusters).toEqual([
        {
          name: 'cluster',
          cluster: { server, 'certificate-authority': '/etc/kube-ca/ca.crt' },
        },
      ]);
      expect(kubeconfig.contexts).toEqual([
        { name: 'terminal', context: { cluster: 'cluster', user: 'oidc' } },
      ]);
      expect(kubeconfig['current-context']).toBe('terminal');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('signs in with kubelogin authcode-keyboard, caches in /tmp, and asks for no offline_access', () => {
    const { dir, status } = runStartupScript('10.96.0.1');
    try {
      expect(status).toBe(0);
      const text = fs.readFileSync(path.join(dir, 'kubeconfig'), 'utf8');
      const kubeconfig = yaml.load(text) as any;
      expect(kubeconfig.users).toEqual([
        {
          name: 'oidc',
          user: {
            exec: {
              apiVersion: 'client.authentication.k8s.io/v1',
              command: 'kubectl',
              args: [
                'oidc-login',
                'get-token',
                '--oidc-issuer-url=https://issuer.example.test',
                '--oidc-client-id=fake-client-id',
                '--oidc-redirect-url=https://headlamp.example.test/terminal-callback',
                '--grant-type=authcode-keyboard',
                `--token-cache-dir=${dir}/.kube/cache/oidc-login`,
              ],
              interactiveMode: 'IfAvailable',
            },
          },
        },
      ]);
      // The cache is under /tmp in the Pod, a memory-backed emptyDir.
      expect(TOKEN_CACHE_DIR.startsWith('/tmp/')).toBe(true);
      expect(text).not.toMatch(/offline|extra-scope|refresh/);
      expect(STARTUP_SCRIPT).not.toMatch(/offline|extra-scope|refresh/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    ['a newline', { TERMINAL_CLIENT_ID: 'kubectl\n  user: {}' }],
    ['a space', { TERMINAL_REDIRECT_URL: 'https://x.example.test/a b' }],
    ['a quote', { TERMINAL_ISSUER_URL: 'https://x.example.test/"' }],
    ['nothing', { TERMINAL_CLIENT_ID: '' }],
  ])('refuses a sign-in setting with %s and writes no kubeconfig', (_what, override) => {
    const { dir, status, stderr } = runStartupScript('10.96.0.1', { ...FAKE_ENV, ...override });
    try {
      expect(status).toBe(1);
      expect(stderr).toContain('headlamp-terminal: a sign-in setting');
      expect(fs.existsSync(path.join(dir, 'kubeconfig'))).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('is valid sh', () => {
    expect(() => execFileSync('/bin/sh', ['-n', '-c', STARTUP_SCRIPT])).not.toThrow();
  });
});
