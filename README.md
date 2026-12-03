# headlamp-terminal-plugin

A Headlamp plugin for long-lived shells inside a cluster. Headlamp creates
and attaches to each shell Pod through its normal API proxy, as the signed-in
user. `kubectl` inside the shell signs in to the identity provider by itself
with [kubelogin](https://github.com/int128/kubelogin), and one click hands the
code back. Headlamp never handles a token and stays stock: no fork, no backend
code.

Built with `@kinvolk/headlamp-plugin` 0.14.0, the tooling of Headlamp v0.46.0.

## How sign-in works

1. In a terminal, the user runs a command such as `kubectl get nodes`.
2. The shell's kubeconfig runs `kubectl oidc-login get-token
   --grant-type=authcode-keyboard`. kubelogin prints
   `Please visit the following URL in your browser: <link>` and waits at
   `Enter code: `.
3. The user clicks the link. The terminal starts waiting for sign-in and opens
   the link in a new tab. With an identity-provider session, the provider
   redirects straight to `/terminal-callback?code=…&state=…`.
4. The callback page removes the query string from the address bar, posts
   `{ code, state }` on the same-origin `BroadcastChannel`
   `headlamp-terminal-signin`, and tries to close itself.
5. The waiting terminal whose link carried that `state` types the code and
   Enter. kubelogin exchanges it from inside the Pod with the PKCE verifier
   only it holds, caches the ID token in `/tmp`, and `kubectl` runs.

The browser only sees a one-time code that is useless without the PKCE
verifier in the Pod.

## Cluster setup

The admin creates these in each terminal namespace (default
`headlamp-terminals`):

- A ConfigMap `headlamp-terminal`, which the plugin reads as the user:

  | Key           | Example                                             |
  | ------------- | --------------------------------------------------- |
  | `image`       | `registry.example.com/headlamp-terminal:1@sha256:…` |
  | `issuerURL`   | `https://id.example.com`                            |
  | `clientID`    | `kubectl`                                           |
  | `redirectURL` | `https://headlamp.example.com/terminal-callback`    |

  If it is missing or unreadable, the Terminals page says terminals are not
  set up in that namespace.

- Pod Security `restricted` on the namespace. The Pods pass it.
- For users who are not cluster admins, a RoleBinding to a ClusterRole like:

  ```yaml
  rules:
    - apiGroups: ['']
      resources: [pods]
      verbs: [create, get, list, watch, delete]
    - apiGroups: ['']
      resources: [pods/attach]
      verbs: [create, get]
    - apiGroups: ['']
      resources: [configmaps]
      resourceNames: [headlamp-terminal]
      verbs: [get]
  ```

  RBAC cannot say "only Pods I created", so give each user their own
  namespace and set it in the plugin settings.

Outside the namespace:

- An OIDC client with the ID from `clientID`: public (no secret), the
  `authorization_code` grant only, scope `openid`, the redirect URL above. Do
  not allow `refresh_token` or `offline_access`; kubelogin then has no refresh
  token and signs in again when the ID token expires. Enforce PKCE for public
  clients if the provider can.
- The API server trusting the issuer with the client ID as an audience.

## Using it

- **Terminals** in a cluster's sidebar lists the Pods labelled
  `headlamp.dev/terminal=true` in the terminal namespace.
- **New terminal** creates a Pod, waits until it runs, and opens it.
- **Open** attaches. Press Enter if no prompt appears: attaching does not
  replay the screen.
- **Close** only detaches. The shell keeps running; nothing sends `exit` or
  deletes the Pod.
- **Delete** asks first. Ended Pods are listed until deleted. Nothing is
  cleaned up automatically.
- **Settings → Plugins → headlamp-terminal-plugin** sets the terminal
  namespace per cluster.

## The terminal Pod

See [src/terminalPod.ts](src/terminalPod.ts). In short: `restartPolicy:
Never`, no service-account token, no service links, UID/GID 1000 under the
`restricted` profile, a memory-backed `/tmp` of 64Mi, the cluster's
`kube-root-ca.crt` at `/etc/kube-ca`, and the OIDC settings by
`configMapKeyRef`. The startup script writes `/tmp/kubeconfig` with one
cluster and one exec user, then runs `/bin/sh`. It refuses a setting with a
character outside a conservative URL set rather than write a malformed
kubeconfig; the Pod then ends and its log says why.

## Terminal image

[image/Dockerfile](image/Dockerfile): `alpine/k8s` 1.35.11 pinned by digest,
plus kubelogin v1.36.5 installed as `/usr/local/bin/kubectl-oidc_login`. The
build verifies the release zip's SHA-256. linux/amd64 only.

```sh
docker build --platform linux/amd64 -t <registry>/headlamp-terminal:<tag> image/
```

## Releases

[.github/workflows/build.yml](.github/workflows/build.yml) checks every push
and pull request. Pushing a tag `vX.Y.Z` that matches `package.json` also:

- publishes `headlamp-terminal-plugin-X.Y.Z.tar.gz` and its `.sha256` as a
  GitHub release;
- pushes the terminal image as
  `ghcr.io/hmm-999/headlamp-shell-terminal:vX.Y.Z`.

## Installing the plugin

`npm run package` writes `headlamp-terminal-plugin-<version>.tar.gz`, with a
`headlamp-terminal-plugin/` folder holding `main.js` and `package.json`.
Extract it into a directory Headlamp loads plugins from.

The Helm chart's `pluginsManager` cannot install it: pluginctl 0.1.1, the
only published version, accepts only `https://artifacthub.io/packages/…`
sources and deletes plugin folders it was not configured with. One way that
keeps Headlamp stock is an init container that downloads the tarball, checks
its SHA-256 and extracts it into an `emptyDir` that Headlamp reads with
`-user-plugins-dir`.

## Development

The tooling fails on Node 26 (`require is not defined in ES module scope` in
yargs); use Node 24.

```sh
npm ci
npm run lint
npm run tsc
npm run test
npm run build
```

Tests the spec asks for:

| Spec | Test                                                             |
| ---- | ---------------------------------------------------------------- |
| P1   | `src/terminalPod.test.ts`, `P1 terminalPod: the Pod builder`     |
| P2   | `src/terminalPod.test.ts`, `P2 startup script, run with /bin/sh` |
| P3   | `src/signIn.test.ts`, `src/components/CallbackPage.test.tsx`     |
| P4   | `src/signIn.test.ts`, `src/components/TerminalView.test.tsx`     |
| P5   | `src/attach.test.ts`, `src/components/TerminalView.test.tsx`     |

## Limits

- The authorization code travels in the callback URL, so it can appear in a
  reverse proxy's access log, and the terminal echoes it at kubelogin's
  prompt. It is single-use and useless without the PKCE verifier.
- Anyone who can exec into a shell Pod can read its cached ID token in
  `/tmp`, valid for at most its remaining lifetime.
- The API server checks ID tokens offline, so revoking an identity-provider
  session does not end a token already issued before it expires.
- A shell starts in the image's working directory (`/apps` for alpine/k8s),
  which the shell user cannot write to; `HOME` is `/tmp`.
