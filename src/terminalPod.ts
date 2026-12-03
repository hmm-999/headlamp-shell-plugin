import { TERMINAL_CONFIGMAP, TERMINAL_CONTAINER, TERMINAL_LABEL } from './constants';

/** Where kubelogin caches the ID token inside the Pod. */
export const TOKEN_CACHE_DIR = '/tmp/.kube/cache/oidc-login';

/**
 * Script the shell container runs once when it starts.
 *
 * It writes a kubeconfig for the API server of the cluster the Pod runs in. The kubeconfig's
 * only user signs in by itself: kubectl runs kubelogin as an exec credential plugin, which prints
 * a sign-in link and reads the authorization code from the terminal. The OIDC settings come from
 * the environment, which the Pod fills from the terminal ConfigMap. The Pod holds no credential.
 *
 * The settings are written into YAML as plain scalars, so the script refuses a value with a
 * character outside a conservative URL set rather than risk a malformed or altered kubeconfig.
 */
export const STARTUP_SCRIPT = `umask 077
for value in "$TERMINAL_ISSUER_URL" "$TERMINAL_CLIENT_ID" "$TERMINAL_REDIRECT_URL"; do
  case "$value" in
    ''|*[!A-Za-z0-9._~:/%-]*)
      echo "headlamp-terminal: a sign-in setting in ConfigMap ${TERMINAL_CONFIGMAP} is empty or has an unsupported character" >&2
      exit 1
      ;;
  esac
done
host="$KUBERNETES_SERVICE_HOST"
case "$host" in *:*) host="[$host]" ;; esac
cat > /tmp/kubeconfig <<EOF
apiVersion: v1
kind: Config
clusters:
- name: cluster
  cluster:
    server: https://$host:$KUBERNETES_SERVICE_PORT
    certificate-authority: /etc/kube-ca/ca.crt
users:
- name: oidc
  user:
    exec:
      apiVersion: client.authentication.k8s.io/v1
      command: kubectl
      args:
      - oidc-login
      - get-token
      - --oidc-issuer-url=$TERMINAL_ISSUER_URL
      - --oidc-client-id=$TERMINAL_CLIENT_ID
      - --oidc-redirect-url=$TERMINAL_REDIRECT_URL
      - --grant-type=authcode-keyboard
      - --token-cache-dir=${TOKEN_CACHE_DIR}
      interactiveMode: IfAvailable
contexts:
- name: terminal
  context:
    cluster: cluster
    user: oidc
current-context: terminal
EOF
export KUBECONFIG=/tmp/kubeconfig HOME=/tmp TERM=xterm-256color
exec /bin/sh
`;

/** Environment variables of the shell container, and the ConfigMap key each one comes from. */
export const TERMINAL_ENV_KEYS = {
  TERMINAL_ISSUER_URL: 'issuerURL',
  TERMINAL_CLIENT_ID: 'clientID',
  TERMINAL_REDIRECT_URL: 'redirectURL',
} as const;

/** A Pod manifest, as sent to the API server. */
export interface PodManifest {
  apiVersion: 'v1';
  kind: 'Pod';
  metadata: { name: string; namespace: string; labels: Record<string, string> };
  spec: Record<string, any>;
}

const NAME_ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz';

/** Returns a new name for a terminal Pod, such as `headlamp-term-x7k2p`. */
export function newTerminalName(length = 5): string {
  const random = new Uint32Array(length);
  globalThis.crypto.getRandomValues(random);
  const suffix = Array.from(random, n => NAME_ALPHABET[n % NAME_ALPHABET.length]).join('');
  return `headlamp-term-${suffix}`;
}

/**
 * Builds a terminal Pod. Its shell keeps running when the browser detaches, until the user exits
 * it or deletes the Pod. The Pod passes the "restricted" Pod Security Standard and holds no
 * credential: no service account token, and the sign-in settings only by reference to the
 * terminal ConfigMap.
 *
 * @param name - Pod name.
 * @param namespace - The user's terminal namespace.
 * @param image - Image with /bin/sh, kubectl and kubectl-oidc_login, from the terminal ConfigMap.
 */
export function terminalPod(name: string, namespace: string, image: string): PodManifest {
  return {
    apiVersion: 'v1',
    kind: 'Pod',
    metadata: {
      name,
      namespace,
      labels: {
        'app.kubernetes.io/managed-by': 'headlamp',
        [TERMINAL_LABEL]: 'true',
      },
    },
    spec: {
      restartPolicy: 'Never',
      automountServiceAccountToken: false,
      enableServiceLinks: false,
      securityContext: {
        runAsNonRoot: true,
        runAsUser: 1000,
        runAsGroup: 1000,
        seccompProfile: { type: 'RuntimeDefault' },
      },
      containers: [
        {
          name: TERMINAL_CONTAINER,
          image,
          command: ['/bin/sh', '-c', STARTUP_SCRIPT],
          stdin: true,
          tty: true,
          stdinOnce: false,
          env: Object.entries(TERMINAL_ENV_KEYS).map(([envName, key]) => ({
            name: envName,
            valueFrom: { configMapKeyRef: { name: TERMINAL_CONFIGMAP, key } },
          })),
          securityContext: {
            allowPrivilegeEscalation: false,
            capabilities: { drop: ['ALL'] },
          },
          resources: {
            requests: { cpu: '50m', memory: '64Mi' },
            limits: { cpu: '1', memory: '512Mi' },
          },
          volumeMounts: [
            { name: 'tmp', mountPath: '/tmp' },
            { name: 'kube-ca', mountPath: '/etc/kube-ca', readOnly: true },
          ],
        },
      ],
      volumes: [
        { name: 'tmp', emptyDir: { medium: 'Memory', sizeLimit: '64Mi' } },
        { name: 'kube-ca', configMap: { name: 'kube-root-ca.crt' } },
      ],
    },
  };
}
