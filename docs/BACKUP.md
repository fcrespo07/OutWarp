# Backups, restore and moving the server

Everything the server knows lives in **one directory**. Back it up and you can
rebuild the server anywhere.

| Where you run it | The directory |
|---|---|
| Linux (`install.sh`, systemd) | `/etc/outwarp/` |
| Windows (native installer) | `C:\ProgramData\outwarp\` |
| Docker / Kubernetes | `/data` in the container (the `outwarp-data` volume in the Compose file) |

What is inside:

| File | What it is | Secret? |
|---|---|---|
| `server_config.json` | Server WireGuard key, the secret upgrade path, the server's own signing key, client list settings | **Yes** |
| `clients.sqlite` | Every client: name, IP, public key, PSK, expiry, state | **Yes** (PSKs) |
| `tls/` | The self-signed certificate and its private key | **Yes** (key) |
| `traffic.sqlite` | Traffic history (7 days) | No, but private |
| `logs/`, `panel_sessions.json` | Logs, hashed panel sessions | Not worth keeping |

`wg0.conf` is **not** worth backing up: `outwarp-server restart` regenerates it
from the files above. The Docker Compose file also mounts `/etc/wireguard` in a
volume (`outwarp-wg`); it is rebuilt the same way.

Treat the backup like a password vault. Whoever holds it can impersonate your
server and read the client list. Encrypt it (`age`, `gpg`, your backup tool) and
keep it off the server.

## Back up

Linux:

```bash
sudo tar czf outwarp-backup-$(date +%F).tar.gz -C /etc outwarp
```

Docker Compose, with the stack running or stopped:

```bash
docker run --rm -v outwarp_outwarp-data:/data -v "$PWD":/backup alpine \
  tar czf /backup/outwarp-backup-$(date +%F).tar.gz -C /data .
```

(The volume is called `<project>_outwarp-data`; check `docker volume ls`. With
the Compose file in `deploy/docker/` the project is `outwarp`.)

Kubernetes: copy the PVC's contents the way you copy any volume
(`kubectl cp`, a snapshot, Velero).

Windows native: copy `C:\ProgramData\outwarp\` while the service is stopped.

A nightly job is enough; the files change only when you add, revoke or rotate a
client, or when the traffic history grows.

## Restore on the same or a new machine

1. Install the server software (installer, `install.sh` or the image) but do
   **not** run `setup` again: it would create a new identity.
2. Put the directory back in its place with the same ownership and modes
   (`server_config.json`, `tls/` and the databases are root-only).
3. Start it: `sudo outwarp-server restart` (Linux), `docker compose up -d`
   (Docker), or restart the service.
4. `outwarp-server doctor` should be green and `list-clients` should show your
   clients; they reconnect by themselves.

Clients never notice a restore, because their keys, the pinned certificate key
and the upgrade path are all in the backup.

## Moving to a new address

- **The endpoint is a hostname you control** (recommended): point the DNS name at
  the new machine after the restore. Existing profiles keep working.
- **The endpoint is a bare IP**: that IP is written into every `.owcfg` and into
  the client's routing exceptions, so each client needs a new profile.
  `outwarp-server rotate-client <name>` issues one per client. This is the main
  reason to use a hostname even without the domain branch.
- Opening the same public port on the new machine is on you (firewall, router,
  cloud security group).

## Lost the backup

You have to start over: new server, new `.owcfg` for every client. Nothing in
the client alone can recreate the server's keys.

## Test it once

A backup you have never restored is a hope. Restore into a throwaway container
or VM once and check that `outwarp-server list-clients` and `doctor` look right.
