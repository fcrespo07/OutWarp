# Deploying OutWarp Server with Docker / Kubernetes

The OutWarp server runs perfectly fine on bare metal via the standard installer
(`curl … install.sh | sudo bash`). This document covers the containerised
paths instead:

- **Docker Compose** (`deploy/docker/compose.yml`) — single host: a VPS, a
  home server, or **a Windows PC with Docker Desktop** (the recommended way to
  run the server on Windows).
- **Kubernetes (k3s / k8s)** — clusters with persistent storage and the rolling
  `ghcr.io/fcrespo07/outwarp-server:main` image (the development branch).

The image is public: `docker pull ghcr.io/fcrespo07/outwarp-server:latest`
works without logging in to GitHub.

> The OutWarp **client** is a desktop / TUI application. Don't containerise it —
> install it on the machine that needs the tunnel.

---

## Prerequisites

In every scenario you need:

- A public IPv4 address (or a DNS name resolving to one) that clients can
  reach. CGNAT and double-NAT setups will not work without an external
  reverse proxy.
- **Only one** TCP port reachable from the public internet: `OUTWARP_PORT`
  (default `443`). Client enrolment goes through this same port — there is no
  second public port to open. Open it on your firewall / router / cloud
  security group **before** running the installer's probe.
- A kernel with WireGuard: Linux ≥ 5.6 on a Linux host, or Docker Desktop's
  own Linux VM on Windows (WSL 2 backend). The container does not ship
  `wireguard.ko`; `wg-quick` uses the kernel it runs on.
- `NET_ADMIN` + `NET_RAW` capabilities for the container (configured in the
  manifests below — Docker compose and the k8s Deployment already grant
  them).

---

## Docker (single host)

The published image lives at:

```
ghcr.io/fcrespo07/outwarp-server:latest    # newest stable release
ghcr.io/fcrespo07/outwarp-server:0.20.2    # pinned to an exact release
ghcr.io/fcrespo07/outwarp-server:0.20      # newest patch of a stable minor
ghcr.io/fcrespo07/outwarp-server:1.0.0rc2  # a pre-release, only by exact name
ghcr.io/fcrespo07/outwarp-server:main      # development: every push to main
```

`latest` only moves when a **stable** release is published; pre-releases
(release candidates) and `main` never touch it. Compose uses `latest` unless
you set `OUTWARP_IMAGE_TAG` in `.env`.

Multi-arch: `linux/amd64` + `linux/arm64` (Raspberry Pi 5 included).

### One-shot `docker run` (Linux, tunnel only)

Without the web panel; prefer Compose above.

```bash
docker volume create outwarp-data

docker run -d \
  --name outwarp-server \
  --restart unless-stopped \
  --network host \
  --cap-add NET_ADMIN \
  --cap-add NET_RAW \
  -e OUTWARP_ENDPOINT="your-server.example.com" \
  -e OUTWARP_PORT="443" \
  -e OUTWARP_WG_PORT="51820" \
  -e OUTWARP_SUBNET="10.0.0.0/24" \
  -e OUTWARP_SERVER_ADDRESS="10.0.0.1/24" \
  -v outwarp-data:/data \
  ghcr.io/fcrespo07/outwarp-server:latest
```

Notes:

- `--network host` is the simplest correct choice: wstunnel binds the WSS
  port directly to the host NIC and the WireGuard interface lives in the host
  netns, which is where traffic ultimately needs to flow. Bridge networking
  with `-p 443:443` works for wstunnel but adds a NAT hop and breaks the WG
  ↔ host routing.
- `OUTWARP_ENDPOINT` is baked into every `.owcfg` you later generate, so make
  sure it's the address clients should connect to.
- The first launch runs `outwarp-server init`, which generates TLS keys,
  WireGuard keys and writes `server_config.json` into `/data`. Subsequent
  restarts skip init (idempotent) and jump straight to `serve`.

### Adding clients

```bash
# Generate a profile for a new client and copy it out of the container:
docker exec outwarp-server outwarp-server --config-dir /data add-client laptop
docker cp outwarp-server:/data/laptop.owcfg ./laptop.owcfg
# laptop.owcfg carries a one-time enrolment token (15 min): whoever imports
# it first becomes this client. Send it over a private channel.
```

Other useful subcommands inside the container:

```bash
docker exec outwarp-server outwarp-server --config-dir /data list-clients
docker exec outwarp-server outwarp-server --config-dir /data disable-client laptop   # reversible: enable-client
docker exec outwarp-server outwarp-server --config-dir /data revoke-client laptop
docker exec outwarp-server outwarp-server --config-dir /data status
docker exec outwarp-server outwarp-server --config-dir /data doctor
```

### Docker Compose (recommended)

`deploy/docker/compose.yml` runs the same two containers as the Kubernetes
pod: `outwarp-server` (the tunnel) and `outwarp-panel` (the web admin panel),
sharing `/data` and the server's network and process namespaces. It uses
bridge networking, so the same file works on a Linux host and on Docker
Desktop for Windows.

```bash
cd deploy/docker
cp .env.example .env        # set OUTWARP_ENDPOINT (and the port if not 443)
docker compose up -d
docker compose logs -f outwarp-server
# The panel's admin token, printed once on the first start:
docker compose logs outwarp-panel
# Lost it? Make a new one (the old one and its sessions stop working):
docker compose exec outwarp-panel outwarp-server --config-dir /data admin-token --rotate
```

The panel listens on `https://localhost:9443` on the Docker host only (it is
published on `127.0.0.1`). From another machine, reach it through an SSH
tunnel (`ssh -L 9443:localhost:9443 host`) or put a reverse proxy with its
own authentication in front of it; do not publish it on the internet.

Add clients from the panel (Clients → Add client, then download the
`.owcfg`) or from the command line:

```bash
docker compose exec -w /data outwarp-server outwarp-server --config-dir /data add-client phone
docker compose cp outwarp-server:/data/phone.owcfg ./phone.owcfg
```

Everything the server keeps lives in the `outwarp-data` volume: config, TLS
certificate, client database, traffic history (`traffic.sqlite`) and logs.
Back it up with `docker run --rm -v outwarp_outwarp-data:/data -v "$PWD":/b alpine tar czf /b/outwarp-data.tgz -C /data .`.

To update: `docker compose pull && docker compose up -d`.

### Windows (Docker Desktop)

On Windows the recommended server is this same Compose file under Docker
Desktop: the same image and code path as every Linux and Kubernetes server,
with the web panel included. The native Windows server (the installer's
"server" option, WireGuard for Windows + wstunnel under the OutWarp Server
app) remains available as an alternative.

1. Install [Docker Desktop](https://docs.docker.com/desktop/setup/install/windows-install/)
   with the **WSL 2 backend** (the default). Hyper-V-only mode is not supported.
2. Get `deploy/docker/compose.yml` and `.env.example` (clone the repository
   or download both files into a folder), copy `.env.example` to `.env` and
   set `OUTWARP_ENDPOINT` to your public IP or DNS name.
3. In PowerShell, in that folder:
   ```powershell
   docker compose up -d
   docker compose logs outwarp-panel
   ```
   The last command shows the panel's admin token, printed once on the first
   start. Save it in your password manager.
4. Open `https://localhost:9443`, accept the self-signed certificate warning
   and log in with the token.
5. Let the tunnel port in:
   - **Windows Defender Firewall**: if clients cannot connect, allow inbound
     TCP on `OUTWARP_PORT`.
   - **Router**: forward TCP `OUTWARP_PORT` to this PC's LAN IP.
6. Check it from the panel's Doctor screen, or with
   `docker compose exec outwarp-server outwarp-server --config-dir /data doctor`.

Things to know on Windows:

- The tunnel is only up while Docker Desktop runs: enable *Start Docker
  Desktop when you sign in* in its settings, and keep the PC from sleeping.
- Port 443 may already be taken on Windows (IIS, another VPN, a web server).
  Pick another port in `.env` (e.g. `8443`) and forward that one instead;
  clients get it in their `.owcfg`.
- WireGuard runs in Docker Desktop's Linux VM, not on Windows: nothing is
  installed in Windows itself and uninstalling is `docker compose down -v`.

---

---

## Kubernetes (k3s / k8s)

Manifests live in `deploy/kubernetes/`:

```
namespace.yaml      # creates ns/outwarp
configmap.yaml      # OUTWARP_* env vars (EDIT before applying)
pvc.yaml            # 256 Mi persistent storage for /data
deployment.yaml     # the actual workload — initContainer + main container
service.yaml        # ClusterIP for in-cluster name resolution
kustomization.yaml  # bundles everything for `kubectl apply -k`
```

### 1. Edit the ConfigMap

Open `deploy/kubernetes/configmap.yaml` and replace at least:

| Key | What to set it to |
|---|---|
| `OUTWARP_ENDPOINT` | Public IP or DNS name clients will dial. Baked into `.owcfg`. |
| `OUTWARP_PORT` | Public TCP/WSS port. Must be reachable from the internet — the **only** port that needs to be. |
| `OUTWARP_WG_PORT` | Loopback UDP port; change only if it collides with another wg-* service on the node. |
| `OUTWARP_SUBNET` | A subnet that does **not** overlap your LAN, pod CIDR or service CIDR. |
| `OUTWARP_SERVER_ADDRESS` | First usable address of that subnet (e.g. `10.0.0.1/24`). |
| `OUTWARP_ENROLL_PORT` *(optional)* | Loopback client-enrolment port, default `8444`. Never opened on the router — clients enrol through `OUTWARP_PORT`. Change only if `8444` collides with something else on the node. |

### 2. Apply with kustomize

```bash
kubectl apply -k deploy/kubernetes/
kubectl -n outwarp get pods -w
kubectl -n outwarp logs -f deployment/outwarp-server -c outwarp-init
kubectl -n outwarp logs -f deployment/outwarp-server
```

The init container runs `outwarp-server init`, which is idempotent —
re-applying or restarting the pod will not regenerate keys once
`/data/server_config.json` exists.

### 3. Add a client

```bash
POD=$(kubectl -n outwarp get pod -l app=outwarp-server -o name | head -1)

kubectl -n outwarp exec "$POD" -- \
  outwarp-server --config-dir /data add-client laptop

kubectl -n outwarp cp "${POD#pod/}:/data/laptop.owcfg" ./laptop.owcfg
```

Other admin commands work the same way:

```bash
kubectl -n outwarp exec "$POD" -- outwarp-server --config-dir /data list-clients
kubectl -n outwarp exec "$POD" -- outwarp-server --config-dir /data disable-client laptop   # reversible: enable-client
kubectl -n outwarp exec "$POD" -- outwarp-server --config-dir /data revoke-client laptop
kubectl -n outwarp exec "$POD" -- outwarp-server --config-dir /data doctor
```

### Why `hostNetwork: true`?

`hostNetwork: true` (set in `deployment.yaml`) binds wstunnel directly to the
node's NIC and lets WireGuard create `wg0` in the host network namespace —
which is what you want for a VPN gateway: clients reach the node's public IP
directly, no kube-proxy DNAT or LoadBalancer needed. The trade-off is that
the port (`OUTWARP_PORT`) must be free on every node that could schedule the
pod; combined with `replicas: 1` this is fine because WireGuard is stateful
and must not scale horizontally anyway.

### Raspberry Pi 5 / k3s

The published image is multi-arch (`linux/amd64` + `linux/arm64`) so the same
manifests work on a Pi 5 cluster. There's also `deploy/build-pi.sh` which
builds the image on-device and imports it straight into the k3s containerd —
useful if you don't want to rely on GHCR. After the image is loaded, switch
`spec.template.spec.containers[*].image` in `deployment.yaml` to the local
tag (e.g. `outwarp-server:v0.5.5`) and set `imagePullPolicy: Never`.

### Liveness and restarts

`outwarp-server serve` exits with code 3 when its internal `ServerManager`
enters the `ERROR` state (e.g. wstunnel or WireGuard died and couldn't
recover) — that non-zero exit is what makes the container runtime's restart
policy (`restart: unless-stopped` in Compose, the Pod's default `Always` in
`deployment.yaml`) actually restart it, instead of leaving a dead process
sitting in a healthy-looking container.

The `outwarp-server` container's `livenessProbe` in `deployment.yaml` runs
`pgrep -x wstunnel` + a check that `wg0` exists, rather than opening a TCP
connection to `OUTWARP_PORT`: a raw TCP probe never completes the WSS
handshake wstunnel expects, so it both logs a `tls handshake eof` line on
every probe and hardcodes a port that has to be kept in sync with the
ConfigMap by hand.

### Storage

The PVC uses `storageClassName: local-path`, which is the default on k3s
(provisions a directory under `/var/lib/rancher/k3s/storage/`). On full
upstream Kubernetes you'll need to change that to whatever your cluster
exposes (`standard`, `gp2`, …). 256 Mi is more than enough: the persistent
data is `server_config.json`, the TLS certificate, `clients.sqlite`, the
traffic history (`traffic.sqlite`, 7 days of one-a-minute samples) and
`logs/`.

---

## Image tags published from CI

`.github/workflows/docker-publish.yml` pushes to `ghcr.io` on every push to
`main` and every `v*` tag:

| Trigger | Tags pushed |
|---|---|
| push to `main` | `main`, `sha-<short>` |
| stable tag `v0.20.2` | `0.20.2`, `0.20`, `latest`, `sha-<short>` |
| pre-release tag `v1.0.0rc2` | `1.0.0rc2`, `sha-<short>` (never `latest`) |

A stable tag is exactly `vMAJOR.MINOR.PATCH`; anything else is a pre-release.

For production prefer a pinned tag such as `0.20.2` and an explicit
`imagePullPolicy: IfNotPresent`. The bundled k8s manifests use `:main` +
`imagePullPolicy: Always` because they're aimed at a homelab where rolling
on every push is the point.

---

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| `outwarp-server init` exits with "OUTWARP_ENDPOINT is required" | ConfigMap not applied or env var typo. |
| Pod stuck `CrashLoopBackOff` and `wg-quick up wg0` logs `sysctl: not found` | Old image — `procps` was added in 0.5.5. Re-pull `:latest` / use `:0.5.5` or newer. |
| Client connects via WSS but gets no IP / handshake never completes | `OUTWARP_SUBNET` clashes with the client's LAN, OR `NET_ADMIN` capability missing. |
| Clients connect but cannot reach the internet | IP forwarding disabled on the host (`sysctl net.ipv4.ip_forward`) or NAT/MASQUERADE rule missing — `outwarp-server doctor` will tell you which. |
| `exec format error` on Raspberry Pi | Image was pulled as `amd64`. Confirm with `docker image inspect` and re-pull on the Pi so it picks the `arm64` manifest. |
| Client error "Could not reach the enrolment endpoint through the tunnel port" | The enrolment listener isn't up inside the container — check the `serve` logs for "Could not start the enrolment listener" (`OUTWARP_ENROLL_PORT` already taken on the node) and restart the pod. |
| Client error "Unsupported schema_version 4 … Update OutWarp client" | The client is older than 0.13; profiles from this server enrol through the tunnel port, which it cannot do. Update the client, or issue the profile with `add-client --embed-key`. |

When in doubt run `outwarp-server --config-dir /data doctor` inside the
container — it inspects binaries, kernel modules, listen ports, IP forwarding
and NAT rules and prints actionable fix hints.
