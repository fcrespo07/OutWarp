# Running behind an existing reverse proxy

OutWarp's **domain branch** puts a normal web server in front of wstunnel so the
public port shows an ordinary page and a real certificate. The setup wizard
builds that with Caddy. If something else already owns port 443 on the machine
(Traefik, Nginx Proxy Manager, nginx), you have two options.

> **Status.** Only the Caddy path is built into the wizard and covered by the
> project's tests. The nginx, Traefik and Nginx Proxy Manager snippets below are
> **starting points that have not been run against OutWarp**: they use standard
> WebSocket proxying, but check them on your setup and report what you find.

## What the proxy has to do

wstunnel (in the domain branch) listens on a plain WebSocket at
`127.0.0.1:<internal_ws_port>` (8080 by default). The front must:

1. Terminate TLS for your domain with a real certificate.
2. Forward **only** requests whose path starts with the secret upgrade path
   **and** that are WebSocket upgrades, to `127.0.0.1:8080`.
3. Serve something harmless for every other request.

The upgrade path is `http_upgrade_path_prefix` in `server_config.json`
(`/etc/outwarp/` on Linux). It is the gate in front of the tunnel: keep it out
of public logs and screenshots.

Enrolment needs no extra route: it travels inside the same WebSocket.

## Option A: existing Caddy (supported)

The wizard never rewrites a Caddyfile it did not write. It adds one `import`
line to `/etc/caddy/Caddyfile` and owns `/etc/caddy/conf.d/outwarp.caddyfile`.
If Caddy already serves other sites on the machine, just run
`sudo outwarp-server setup`, answer *yes* to the domain question, and your other
sites keep working.

## Option B: nginx, Traefik or Nginx Proxy Manager (untested snippets)

Run `sudo outwarp-server setup` with the domain branch so the server config is
written with `tls_mode: acme` and wstunnel listens on loopback. The wizard will
also try to configure Caddy; if Caddy is not installed it prints a hint and you
can ignore it. Then add the route to your own proxy. Replace `vpn.example.com`
and `<UPGRADE_PATH>`.

### nginx

```nginx
server {
    listen 443 ssl;
    server_name vpn.example.com;
    ssl_certificate     /etc/letsencrypt/live/vpn.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/vpn.example.com/privkey.pem;

    location /<UPGRADE_PATH> {
        if ($http_upgrade != "websocket") { return 404; }
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 1h;
        proxy_send_timeout 1h;
        proxy_buffering off;
    }

    location / {
        root /var/www/html;
    }
}
```

### Traefik (file provider)

```yaml
http:
  routers:
    outwarp:
      rule: "Host(`vpn.example.com`) && PathPrefix(`/<UPGRADE_PATH>`)"
      entryPoints: [websecure]
      tls: { certResolver: letsencrypt }
      service: outwarp
  services:
    outwarp:
      loadBalancer:
        servers:
          - url: "http://127.0.0.1:8080"
```

Traefik proxies WebSocket upgrades without extra configuration. If Traefik runs
in a container, `127.0.0.1` is the container itself: use the host's address
(`host.docker.internal` or the Docker bridge gateway) and make sure wstunnel is
not exposed beyond what the proxy needs.

### Nginx Proxy Manager

Create a Proxy Host for your domain with *Websockets Support* on and the
Let's Encrypt certificate requested. Forward to `127.0.0.1:8080` (or the host's
address from NPM's container), and under *Custom locations* add the upgrade
path `/<UPGRADE_PATH>` pointing at that same target. Leave the root of the host
on a harmless page, not on wstunnel.

## Check it

From any machine:

```bash
curl -sI https://vpn.example.com/            # your harmless page
curl -sI https://vpn.example.com/<UPGRADE_PATH>   # must NOT reach wstunnel (404/your page)
```

Then connect with a client. If the client reports a certificate error, the proxy
is not presenting the domain's real certificate; if it hangs, check the proxy's
WebSocket and timeout settings.
