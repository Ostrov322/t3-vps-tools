#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

TARGET_USER=""
TARGET_DOMAIN="t3.example.com"
WORKSPACE_ROOT=""
INSTALL_DIR="/opt/t3-vps-tools"
T3_UPSTREAM="127.0.0.1:3773"
TOOLS_PORT="3880"
WITH_HELPER=1
WITH_BROWSER=1
WITH_VPN=0
DRY_RUN=0

usage() {
  cat <<'EOF'
Usage: sudo ./deploy/install.sh --user <unix-user> [options]

Options:
  --user <name>         Unprivileged Unix user running T3 Code (required)
  --domain <host>       Public hostname served by Nginx (default: t3.example.com)
  --workspace <dir>     Workspace directory for file browser (default: <home>/projects)
  --install-dir <dir>   Target application directory (default: /opt/t3-vps-tools)
  --t3-upstream <addr>  Local T3 Code upstream host:port (default: 127.0.0.1:3773)
  --port <port>         Local port for t3-vps-tools server (default: 3880)
  --without-helper      Skip installing the privileged /etc/hosts + VPN helper
  --without-browser     Skip installing x11vnc + noVNC live browser services
  --with-vpn            Install optional OpenConnect systemd unit template
  --dry-run             Print planned actions without writing system files
  -h, --help            Show this help message
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --user) TARGET_USER="${2:?Missing value for --user}"; shift 2 ;;
    --domain) TARGET_DOMAIN="${2:?Missing value for --domain}"; shift 2 ;;
    --workspace) WORKSPACE_ROOT="${2:?Missing value for --workspace}"; shift 2 ;;
    --install-dir) INSTALL_DIR="${2:?Missing value for --install-dir}"; shift 2 ;;
    --t3-upstream) T3_UPSTREAM="${2:?Missing value for --t3-upstream}"; shift 2 ;;
    --port) TOOLS_PORT="${2:?Missing value for --port}"; shift 2 ;;
    --without-helper) WITH_HELPER=0; shift ;;
    --without-browser) WITH_BROWSER=0; shift ;;
    --with-vpn) WITH_VPN=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage >&2; exit 1 ;;
  esac
done

if [ -z "$TARGET_USER" ]; then
  echo "Error: --user is required." >&2
  usage >&2
  exit 1
fi

if ! id "$TARGET_USER" >/dev/null 2>&1; then
  echo "Error: Unix user '$TARGET_USER' does not exist." >&2
  exit 1
fi

TARGET_GROUP="$(id -gn "$TARGET_USER")"
TARGET_HOME="$(getent passwd "$TARGET_USER" | cut -d: -f6)"
if [ -z "$WORKSPACE_ROOT" ]; then
  WORKSPACE_ROOT="$TARGET_HOME/projects"
fi

if [ "$DRY_RUN" -ne 1 ] && [ "$(id -u)" -ne 0 ]; then
  echo "Error: run install.sh as root (or pass --dry-run to preview)." >&2
  exit 1
fi

if [ ! -f "$REPO_DIR/dist/web/index.html" ] || [ ! -f "$REPO_DIR/dist/server/server/main.js" ]; then
  echo "Error: missing build artifacts in $REPO_DIR/dist. Run 'npm run build' first." >&2
  exit 1
fi

render_template() {
  local src="$1"
  local dest="$2"
  sed \
    -e "s|__USER__|$TARGET_USER|g" \
    -e "s|__GROUP__|$TARGET_GROUP|g" \
    -e "s|__HOME__|$TARGET_HOME|g" \
    -e "s|__DOMAIN__|$TARGET_DOMAIN|g" \
    -e "s|__INSTALL_DIR__|$INSTALL_DIR|g" \
    -e "s|__T3_UPSTREAM__|$T3_UPSTREAM|g" \
    -e "s|__TOOLS_UPSTREAM__|127.0.0.1:$TOOLS_PORT|g" \
    -e "s|__NOVNC_UPSTREAM__|127.0.0.1:6080|g" \
    -e "s|__TOOLS_STATIC_DIR__|$INSTALL_DIR/dist/web|g" \
    "$src" > "$dest"
}

if [ "$DRY_RUN" -eq 1 ]; then
  cat <<EOF
[dry-run] Would install T3 VPS Tools:
  User/Group:    $TARGET_USER:$TARGET_GROUP (home: $TARGET_HOME)
  Domain:        $TARGET_DOMAIN
  Install dir:   $INSTALL_DIR
  Workspace:     $WORKSPACE_ROOT
  T3 upstream:   http://$T3_UPSTREAM
  Tools server:  127.0.0.1:$TOOLS_PORT
  Helper unit:   $WITH_HELPER
  Live browser:  $WITH_BROWSER
  VPN unit:      $WITH_VPN
EOF
  exit 0
fi

install -d -m 0755 "$INSTALL_DIR/dist" "$INSTALL_DIR/node_modules" /etc/t3-vps-tools
cp -a "$REPO_DIR/dist/." "$INSTALL_DIR/dist/"
cp -a "$REPO_DIR/package.json" "$INSTALL_DIR/"
cp -a "$REPO_DIR/node_modules/." "$INSTALL_DIR/node_modules/"
install -m 0644 "$SCRIPT_DIR/nginx/shortcut.css" "$INSTALL_DIR/dist/web/shortcut.css"
install -m 0644 "$SCRIPT_DIR/nginx/shortcut.js" "$INSTALL_DIR/dist/web/shortcut.js"
chown -R "$TARGET_USER:$TARGET_GROUP" "$INSTALL_DIR"

if [ ! -f /etc/t3-vps-tools/env ]; then
  cat > /etc/t3-vps-tools/env <<EOF
HOST=127.0.0.1
PORT=$TOOLS_PORT
T3_UPSTREAM_URL=http://$T3_UPSTREAM
T3_TOOLS_ORIGIN=https://$TARGET_DOMAIN
T3_REQUIRED_SCOPE=access:write
T3_TOOLS_OWNER=$TARGET_USER
DEMO_MODE=false
FILES_ENABLED=true
WORKSPACE_ROOT=$WORKSPACE_ROOT
BROWSER_ENABLED=$([ "$WITH_BROWSER" -eq 1 ] && echo true || echo false)
HOSTS_ENABLED=$([ "$WITH_HELPER" -eq 1 ] && echo true || echo false)
T3_TOOLS_USER=$TARGET_USER
T3_TOOLS_SOCKET=/run/t3-vps-tools/helper.sock
T3_TOOLS_STATE_DIR=/var/lib/t3-vps-tools
T3_TOOLS_HOSTS_PATH=/etc/hosts
T3_TOOLS_PROTECTED_MARKER=# BEGIN t3-vps-tools managed
EOF
  chmod 0640 /etc/t3-vps-tools/env
  chown "root:$TARGET_GROUP" /etc/t3-vps-tools/env
fi

render_template "$SCRIPT_DIR/systemd/t3-vps-tools.service.tmpl" /etc/systemd/system/t3-vps-tools.service

if [ "$WITH_HELPER" -eq 1 ]; then
  install -d -m 0755 /usr/local/lib/t3-vps-tools
  install -m 0755 -o root -g root "$REPO_DIR/helper/t3_tools_helper.py" /usr/local/lib/t3-vps-tools/t3_tools_helper.py
  render_template "$SCRIPT_DIR/systemd/t3-vps-tools-helper.service.tmpl" /etc/systemd/system/t3-vps-tools-helper.service
fi

if [ "$WITH_VPN" -eq 1 ]; then
  install -m 0644 -o root -g root "$SCRIPT_DIR/systemd/t3-openconnect-vpn.service.tmpl" /etc/systemd/system/t3-openconnect-vpn.service
fi

if [ "$WITH_BROWSER" -eq 1 ]; then
  if ! dpkg -s x11vnc novnc websockify xvfb openbox >/dev/null 2>&1; then
    DEBIAN_FRONTEND=noninteractive apt-get update
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      x11vnc novnc websockify xvfb openbox
  fi
  install -m 0755 -o root -g root "$SCRIPT_DIR/browser-vnc/t3-browser-vnc-start" /usr/local/sbin/t3-browser-vnc-start
  render_template "$SCRIPT_DIR/systemd/t3-browser-vnc.service.tmpl" /etc/systemd/system/t3-browser-vnc.service
  render_template "$SCRIPT_DIR/systemd/t3-browser-novnc.service.tmpl" /etc/systemd/system/t3-browser-novnc.service
fi

NGINX_SITE="/etc/t3-vps-tools/nginx-site.conf"
render_template "$SCRIPT_DIR/nginx/t3-vps-tools.conf.tmpl" "$NGINX_SITE"

systemctl daemon-reload
systemctl enable --now t3-vps-tools.service

if [ "$WITH_HELPER" -eq 1 ]; then
  systemctl enable --now t3-vps-tools-helper.service
fi

if [ "$WITH_BROWSER" -eq 1 ]; then
  systemctl enable --now t3-browser-vnc.service t3-browser-novnc.service
  ready=0
  for _ in $(seq 1 25); do
    if ss -tln | grep -q '127\.0\.0\.1:5910' && ss -tln | grep -q '127\.0\.0\.1:6080'; then
      ready=1
      break
    fi
    sleep 0.2
  done
  if [ "$ready" -ne 1 ]; then
    echo "Warning: timed out waiting for 127.0.0.1:5910 and 127.0.0.1:6080." >&2
  fi
  if ss -tln | grep -E '(0\.0\.0\.0|\[::\]|\*):(5910|6080)\b'; then
    echo "ERROR: VNC/noVNC port exposed on non-loopback interface!" >&2
    exit 1
  fi
fi

cat <<EOF
Installation complete.
- Environment file: /etc/t3-vps-tools/env
- Generated Nginx site snippet: $NGINX_SITE
  Include or adapt it in your Nginx vhost and run 'nginx -t && systemctl reload nginx'.
EOF
