# T3 VPS Tools

**A lightweight, security-hardened companion web panel for self-hosted [T3 Code](https://t3.codes) on a VPS.**

It mounts alongside your existing T3 Code instance at `/tools/`, reuses your authenticated T3 browser session (`access:write` scope), and gives you four focused operational tools without opening extra SSH sessions or exposing raw admin ports:

| Module | What it does | Status |
| --- | --- | --- |
| **Live VPS Browser** | Embedded desktop browser (`Xvfb` + `openbox` + Firefox + `x11vnc` + `noVNC`) behind Nginx `auth_request` — ideal for OAuth logins, MFA portals, and manual checks alongside coding agents. | Enabled by default |
| **Workspace File Browser** | Browse, filter, preview UTF-8 text files (up to 256 KiB), download, and drag-and-drop upload files (4 MiB chunks up to 5 GiB, resumable chunk retries) in your VPS workspace directory. | Enabled by default |
| **`/etc/hosts` Editor** | Table + Raw editor with inline validation, protected system entries, unified diff preview, atomic writes (`flock` + `fsync` + inode/hash verification), and 10-revision rollback. | Enabled by default |
| **1-Click Corporate VPN** | Optional OpenConnect integration with MFA push support so coding agents on your VPS can access private work resources with a single click from the browser. | Optional (off by default) |

---

## Screenshots

### 1-Click Corporate VPN & `/etc/hosts` Overview
![VPN and /etc/hosts overview](docs/screenshots/vpn-hosts-overview.png)

### Transactional `/etc/hosts` Diff Preview & Backup Rollback
![Hosts diff preview and rollback](docs/screenshots/hosts-diff-preview.png)

### Sandboxed Workspace File Browser & UTF-8 Preview
![Sandboxed workspace file browser](docs/screenshots/file-browser.png)

---

## Architecture

```mermaid
flowchart LR
    User["Browser (T3 Code Session Cookie)"] -->|"HTTPS /tools/*"| Nginx["Nginx Reverse Proxy\n(auth_request + sub_filter shortcut)"]
    Nginx -->|"/tools/ & /tools/assets/*"| Static["Built React SPA (dist/web)"]
    Nginx -->|"/tools/api/* & /_t3_tools_auth"| Server["Node/TS Backend (127.0.0.1:3880)"]
    Nginx -->|"/tools/browser/* (guarded by auth_request)"| NoVNC["websockify / noVNC (127.0.0.1:6080)"]
    NoVNC --> X11VNC["x11vnc (127.0.0.1:5910) + Xvfb/Firefox"]
    Server -->|"GET /api/auth/session"| T3["Local T3 Code (127.0.0.1:3773)"]
    Server -->|"O_NOFOLLOW + /proc/self/fd"| FS["Workspace Directory"]
    Server -->|"Unix Socket + SO_PEERCRED"| Helper["Python Root Broker (t3_tools_helper.py)"]
    Helper -->|"Atomic replace + 10 backups"| Hosts["/etc/hosts"]
    Helper -.->|"Optional OpenConnect stdin + systemd"| VPN["t3-openconnect-vpn.service"]
```

---

## Optional 1-Click Corporate VPN (OpenConnect)

The VPN integration is **disabled by default** — if you only want the live browser, file browser, and `/etc/hosts` editor, you do not need to configure it at all, and the VPN card stays hidden in the UI.

However, if you run coding agents on your VPS for work tasks that require temporary access to internal staging services or private registries, you can enable the VPN module by setting `T3_VPN_GATEWAY_URL` (plus your systemd unit name in `T3_VPN_SERVICE`). Once configured:

1. Open `/tools/` from the floating `⚙ Tools` shortcut inside T3 Code.
2. Click **Connect** on the VPN card and enter your username/password.
3. Credentials are forwarded once over a peer-credential-checked Unix socket and piped directly into `openconnect --authenticate --passwd-on-stdin` — passwords are never written to disk, passed in CLI arguments, or stored in the browser.
4. Approve the MFA push notification on your phone; the helper validates the gateway redirect host, writes a root-only (`0600`) session cookie file, and starts the tunnel service.
5. Disconnect in one click as soon as your agents finish their task.

---

## Security Model

- **Session Reuse & Scope Check:** Every `/tools/api/*` request validates the caller's T3 Code cookie against `T3_UPSTREAM_URL/api/auth/session` and requires the `access:write` permission/scope.
- **Same-Origin CSRF Protection:** All state-changing `POST`, `PUT`, and `DELETE` endpoints enforce strict `Origin` header validation against `T3_TOOLS_ORIGIN`.
- **Loopback-Only Listeners:** The Node server (`127.0.0.1:3880`), `x11vnc` (`127.0.0.1:5910`), and `websockify/noVNC` (`127.0.0.1:6080`) bind strictly to loopback and are exposed only through Nginx + `auth_request`.
- **Least-Privilege Broker:** Only `/etc/hosts` and optional OpenConnect operations cross into the stdlib-only Python root helper (`t3-vps-tools-helper.service`) over a `0660` Unix domain socket protected with `SO_PEERCRED` UID checks and systemd sandboxing (`ProtectHome=true`, `ProtectSystem=strict`, `NoNewPrivileges=true`). No general root shell is exposed.
- **Symlink, Disk & TOCTOU Protection:** The workspace browser and chunked uploader (`O_NOFOLLOW` + `/proc/self/fd` `realpath` verification, 1 GiB disk reserve check, non-overwriting atomic `link()` publishing), as well as the `/etc/hosts` writer (`flock` + `fsync` + inode/SHA-256 verification before `os.replace`), guard against path escapes, disk exhaustion, and concurrent overwrites.

---

## 10-Second Local Demo

Try the UI and backend locally without a T3 Code instance or root privileges (`DEMO_MODE=true` is restricted to loopback hosts and uses an ephemeral temporary workspace + in-memory hosts/VPN state):

```bash
npm install
npm run build
npm run demo
```

Then open [http://127.0.0.1:3880/tools/](http://127.0.0.1:3880/tools/).

You can test:
- Adding/editing/previewing unified diffs and rolling back backups in `/etc/hosts`
- Simulating 1-click VPN login (auto-approves after 1.2s), cancel, and disconnect
- Browsing, filtering, previewing, downloading, and uploading files in the Workspace File Browser
- Switching between `EN / RU` and `Light / Dark` themes

---

## VPS Deployment Guide

### 1. Build the project

```bash
npm ci
npm run build
```

### 2. Preview or run the installer

Preview the installation plan first with `--dry-run`:

```bash
./deploy/install.sh --user t3user --domain t3.example.com --dry-run
```

Run as root to install the server, Python helper, and noVNC browser services:

```bash
sudo ./deploy/install.sh \
  --user t3user \
  --domain t3.example.com \
  --workspace /home/t3user/projects
```

Optional installer flags:
- `--without-helper`: skip the privileged `/etc/hosts` + VPN broker
- `--without-browser`: skip installing `Xvfb`, `openbox`, `x11vnc`, and `noVNC`
- `--with-vpn`: also install `/etc/systemd/system/t3-openconnect-vpn.service`

### 3. Configure Nginx & optional VPN

1. Review `/etc/t3-vps-tools/env` (to enable OpenConnect VPN, uncomment `T3_VPN_GATEWAY_URL`, set `T3_VPN_PROTOCOL`, and restart `t3-vps-tools` and `t3-vps-tools-helper`).
2. Adapt the generated `/etc/t3-vps-tools/nginx-site.conf` (from [deploy/nginx/t3-vps-tools.conf.tmpl](deploy/nginx/t3-vps-tools.conf.tmpl)) into your TLS/reverse-proxy vhost, then run:

```bash
sudo nginx -t && sudo systemctl reload nginx
```

Once active, your T3 Code page automatically displays a subtle `⚙ Tools` floating shortcut on the right edge linking directly to `/tools/`.

---

## Configuration Reference

See [.env.example](.env.example) for the complete annotated file.

| Variable | Default | Description |
| --- | --- | --- |
| `HOST` / `PORT` | `127.0.0.1` / `3880` | Loopback bind address and port for the Node companion server |
| `T3_UPSTREAM_URL` | `http://127.0.0.1:3773` | Local T3 Code server queried for `/api/auth/session` |
| `T3_TOOLS_ORIGIN` | `https://t3.example.com` | Expected browser `Origin` header on `POST` mutations |
| `T3_REQUIRED_SCOPE` | `access:write` | Required permission/scope in T3 session payload |
| `T3_TOOLS_OWNER` | `t3-operator` | Operator identifier sent to the Unix socket helper |
| `DEMO_MODE` | `false` | Enables loopback-only local demo with in-memory mocks |
| `FILES_ENABLED` | `true` | Enables `/tools/api/files/*` and the Files tab |
| `WORKSPACE_ROOT` | `$HOME/projects` | Directory exposed by the sandboxed workspace browser |
| `UPLOAD_STAGING_DIR` | `$HOME/.cache/t3-vps-tools-uploads` | Same-filesystem staging directory for chunked uploads (avoids `/tmp` under systemd `PrivateTmp=true`) |
| `BROWSER_ENABLED` | `true` | Enables the Live Browser (noVNC) tab |
| `HOSTS_ENABLED` | `true` | Enables `/etc/hosts` editor endpoints |
| `T3_TOOLS_SOCKET` | `/run/t3-vps-tools/helper.sock` | Unix domain socket path shared with the root helper |
| `T3_TOOLS_STATE_DIR` | `/var/lib/t3-vps-tools` | Root-owned directory for `protected.json` and up to 10 backups |
| `T3_TOOLS_PROTECTED_MARKER` | `# BEGIN t3-vps-tools managed` | Non-comment lines above this marker are locked read-only |
| `T3_VPN_GATEWAY_URL` | *(unset)* | Optional HTTPS OpenConnect gateway URL; setting it enables the VPN UI |
| `T3_VPN_PROTOCOL` | `anyconnect` | OpenConnect protocol (`anyconnect`, `gp`, `nc`, `pulse`, `f5`, `fortinet`, `array`) |
| `T3_VPN_SERVICE` | `t3-openconnect-vpn.service` | Systemd unit started/stopped after authentication |
| `T3_VPN_LABEL` | *(unset)* | Custom heading for the VPN card (defaults to `Corporate VPN`) |

---

## Development & Tests

```bash
# Typecheck frontend, shared types, and backend
npm run typecheck

# Run server + React/hook unit tests (Vitest)
npm test

# Run Python helper unit tests (stdlib unittest)
npm run test:helper

# Build production web & server bundles
npm run build
```

---

## License

[MIT](LICENSE)
