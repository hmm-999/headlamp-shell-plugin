# The shell image the terminal Pods run: kubectl from alpine/k8s, plus
# kubelogin installed as the kubectl plugin `oidc-login`, which kubectl runs as
# its exec credential plugin to sign in. See ../README.md#terminal-image.
#
# linux/amd64 only: the kubelogin binary below is the amd64 release.
#   docker build --platform linux/amd64 -t <registry>/headlamp-terminal:<tag> image/

FROM docker.io/alpine/k8s:1.35.11@sha256:be3e72d367419349b77ac6bae2cbb3106f475db746a4b2abad80684d429bd9c2

# kubelogin v1.36.5, https://github.com/int128/kubelogin/releases/tag/v1.36.5.
# The checksum is the release's kubelogin_linux_amd64.zip.sha256; the build
# fails if the download does not match it.
ADD --checksum=sha256:7be27e33aa15ff05c951037e504c45714581f84e7e261a70cb6707bc7e3138c4 \
    https://github.com/int128/kubelogin/releases/download/v1.36.5/kubelogin_linux_amd64.zip \
    /tmp/kubelogin.zip

RUN unzip -p /tmp/kubelogin.zip kubelogin > /usr/local/bin/kubectl-oidc_login \
 && chmod 0755 /usr/local/bin/kubectl-oidc_login \
 && rm /tmp/kubelogin.zip \
 && kubectl oidc-login version

# The terminal Pod also sets UID and GID 1000; see ../src/terminalPod.ts.
USER 1000:1000
