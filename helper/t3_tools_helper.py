#!/usr/bin/python3
"""Local-only privileged broker for T3 VPS Tools.

Manages atomic /etc/hosts updates with backups and optional 1-click OpenConnect
VPN authentication over a peer-credential-checked Unix domain socket.
Never logs HTTP bodies or VPN credentials.
"""

from dataclasses import dataclass
import datetime
import difflib
import fcntl
import hashlib
import http.server
import ipaddress
import json
import os
from pathlib import Path
import pwd
import re
import shlex
import signal
import socket
import socketserver
import stat
import struct
import subprocess
import tempfile
import threading
import time
from urllib.parse import urlparse
import uuid

LIMIT = 128 * 1024
MAX_BACKUPS = 10
SYSTEM_PROTECTED_IPS = frozenset(
    {
        '127.0.0.1',
        '127.0.1.1',
        '::1',
        'fe00::0',
        'ff00::0',
        'ff02::1',
        'ff02::2',
        'ff02::3',
    }
)
ALLOWED_VPN_PROTOCOLS = frozenset(
    {'anyconnect', 'gp', 'nc', 'pulse', 'f5', 'fortinet', 'array'}
)
SERVICE_NAME_RE = re.compile(r'^[A-Za-z0-9@._-]+\.service$')
HOSTNAME_LABEL_RE = re.compile(r'^[A-Za-z0-9_](?:[A-Za-z0-9_-]{0,61}[A-Za-z0-9_])?$')


class Failure(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status
        self.message = message


def now_iso():
    return datetime.datetime.now(datetime.timezone.utc).isoformat()


def read_text_file(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as handle:
        meta = os.fstat(handle.fileno())
        if not stat.S_ISREG(meta.st_mode) or meta.st_size > LIMIT:
            raise Failure(400, 'Unsupported file type or size')
        raw = handle.read(LIMIT + 1)
    if len(raw) > LIMIT:
        raise Failure(400, 'File exceeds maximum allowed size')
    return raw.decode('utf-8'), meta


def sync_directory(path):
    descriptor = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def save_snapshot(path, content):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'wb') as handle:
        handle.write(content.encode('utf-8'))
        os.fchmod(handle.fileno(), 0o600)
        handle.flush()
        os.fsync(handle.fileno())
    sync_directory(path.parent)


def write_text_file(path, content, original, meta):
    fd, tmp = tempfile.mkstemp(prefix='.t3-hosts-', dir=path.parent)
    try:
        with os.fdopen(fd, 'wb') as handle:
            handle.write(content.encode('utf-8'))
            if os.geteuid() == 0:
                os.fchown(handle.fileno(), meta.st_uid, meta.st_gid)
            os.fchmod(handle.fileno(), stat.S_IMODE(meta.st_mode))
            handle.flush()
            os.fsync(handle.fileno())
        latest, latest_meta = read_text_file(path)
        if latest != original or (latest_meta.st_dev, latest_meta.st_ino) != (meta.st_dev, meta.st_ino):
            raise Failure(409, 'Hosts file was modified externally; write cancelled')
        os.replace(tmp, path)
        sync_directory(path.parent)
    finally:
        Path(tmp).unlink(missing_ok=True)


def _compute_protected_lines(content, protected_marker, system_hostname=None):
    if protected_marker and protected_marker in content:
        prefix = content.split(protected_marker, 1)[0]
        return [line for line in prefix.splitlines() if line.strip() and not line.lstrip().startswith('#')]

    hostname_short = system_hostname.split('.', 1)[0].lower() if system_hostname else None
    hostname_full = system_hostname.lower() if system_hostname else None
    protected = []
    for line in content.splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith('#'):
            continue
        fields = line.split('#', 1)[0].split()
        if not fields:
            continue
        try:
            normalized_ip = str(ipaddress.ip_address(fields[0]))
        except ValueError:
            continue
        aliases_lower = {alias.rstrip('.').lower() for alias in fields[1:]}
        matches_hostname = bool(
            (hostname_full and hostname_full in aliases_lower)
            or (hostname_short and hostname_short in aliases_lower)
        )
        if normalized_ip in SYSTEM_PROTECTED_IPS or matches_hostname:
            protected.append(line)
    return protected


class Hosts:
    def __init__(self, path, state_dir, protected_marker='# BEGIN t3-vps-tools managed', system_hostname=None):
        self.path = Path(path)
        self.state = Path(state_dir)
        self.protected_marker = protected_marker or None
        self.state.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.mutex = threading.Lock()
        baseline = self.state / 'protected.json'
        if not baseline.exists():
            content, _ = self.read_file()
            host = system_hostname if system_hostname is not None else socket.gethostname()
            protected = _compute_protected_lines(content, self.protected_marker, host)
            fd = os.open(baseline, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, 'w', encoding='utf-8') as handle:
                handle.write(json.dumps(protected))
                os.fchmod(handle.fileno(), 0o600)
        self.protected = json.loads(baseline.read_text(encoding='utf-8'))

    def read_file(self):
        return read_text_file(self.path)

    @staticmethod
    def version(content):
        return hashlib.sha256(content.encode('utf-8')).hexdigest()

    def backups(self):
        items = sorted(self.state.glob('*.hosts'), key=lambda p: p.stat().st_mtime, reverse=True)
        return [
            {
                'id': p.stem,
                'createdAt': datetime.datetime.fromtimestamp(p.stat().st_mtime, datetime.timezone.utc).isoformat(),
            }
            for p in items
        ]

    def _snapshot_payload(self, content):
        return {
            'content': content,
            'version': self.version(content),
            'protectedLines': self.protected,
            'backups': self.backups(),
        }

    def snapshot(self):
        content, _ = self.read_file()
        return self._snapshot_payload(content)

    def validate(self, content):
        if not isinstance(content, str) or len(content.encode('utf-8')) > LIMIT or '\x00' in content:
            raise Failure(400, 'Invalid hosts content')
        lines = content.splitlines()
        if len(lines) > 2000:
            raise Failure(400, 'Too many lines in hosts file')
        for line in self.protected:
            if lines.count(line) != 1:
                raise Failure(400, 'Protected system entries must remain unchanged')
        found = {}
        warnings = []
        protected_set = set(self.protected)
        for index, line in enumerate(lines, 1):
            if len(line) > 4096 or any(ord(ch) < 32 and ch != '\t' for ch in line):
                raise Failure(400, f'Invalid control characters on line {index}')
            fields = line.split('#', 1)[0].split()
            if not fields:
                continue
            if len(fields) < 2:
                raise Failure(400, f'Missing hostname on line {index}')
            try:
                parsed_ip = ipaddress.ip_address(fields[0])
                address = str(parsed_ip)
            except ValueError as err:
                raise Failure(400, f'Invalid IP address on line {index}') from err
            is_protected = line in protected_set
            for name in fields[1:]:
                stripped_name = name.rstrip('.')
                if len(name) > 253 or not stripped_name or any(
                    not HOSTNAME_LABEL_RE.fullmatch(label) for label in stripped_name.split('.')
                ):
                    raise Failure(400, f'Invalid hostname "{name}" on line {index}')
                key = (stripped_name.lower(), parsed_ip.version)
                if key in found and found[key][0] != address and not (is_protected and found[key][1]):
                    raise Failure(400, f'Conflicting IP address for hostname {name}')
                if key in found:
                    warnings.append(f'Duplicate hostname {name} on line {index}')
                found[key] = (address, is_protected)
        return warnings

    def _make_preview(self, old, content, expected_version):
        version = self.version(old)
        if expected_version != version:
            raise Failure(409, 'Hosts file has changed; reload the current version before retrying')
        warnings = self.validate(content)
        diff = ''.join(
            difflib.unified_diff(
                old.splitlines(True),
                content.splitlines(True),
                fromfile='hosts (current)',
                tofile='hosts (proposed)',
            )
        )
        return {
            'content': content,
            'version': version,
            'protectedLines': self.protected,
            'backups': self.backups(),
            'changed': old != content,
            'diff': diff,
            'warnings': warnings,
        }

    def preview(self, content, expected_version):
        with self.mutex:
            old, _ = self.read_file()
            return self._make_preview(old, content, expected_version)

    def apply(self, content, expected_version):
        with self.mutex, (self.state / 'write.lock').open('a', encoding='utf-8') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            old, meta = self.read_file()
            preview = self._make_preview(old, content, expected_version)
            if not preview['changed']:
                return {**self._snapshot_payload(old), 'changed': False}
            backup = self.state / f'{uuid.uuid4().hex}.hosts'
            save_snapshot(backup, old)
            write_text_file(self.path, preview['content'], old, meta)
            for item in self.backups()[MAX_BACKUPS:]:
                (self.state / f"{item['id']}.hosts").unlink(missing_ok=True)
            return {**self.snapshot(), 'changed': True}

    def rollback(self, identifier, expected_version):
        if not isinstance(identifier, str) or not re.fullmatch(r'[a-f0-9]{32}', identifier):
            raise Failure(400, 'Invalid backup identifier')
        backup_path = self.state / f'{identifier}.hosts'
        if not backup_path.is_file():
            raise Failure(404, 'Backup not found')
        return self.apply(backup_path.read_text(encoding='utf-8'), expected_version)


@dataclass(frozen=True)
class VpnConfig:
    gateway_url: str | None = None
    protocol: str = 'anyconnect'
    service_name: str = 't3-openconnect-vpn.service'
    pre_service_name: str | None = None
    auth_env_path: str = '/run/t3-vps-vpn/auth.env'
    allowed_host: str | None = None

    @property
    def enabled(self):
        return bool(self.gateway_url and self.gateway_url.strip())

    def validated(self):
        if not self.enabled:
            return self
        gateway = self.gateway_url.strip()
        parsed = urlparse(gateway)
        if parsed.scheme != 'https' or not parsed.hostname:
            raise ValueError('T3_VPN_GATEWAY_URL must be a valid https:// URL')
        if self.protocol not in ALLOWED_VPN_PROTOCOLS:
            raise ValueError(f'Unsupported T3_VPN_PROTOCOL: {self.protocol}')
        if not SERVICE_NAME_RE.fullmatch(self.service_name):
            raise ValueError(f'Invalid T3_VPN_SERVICE unit name: {self.service_name}')
        pre_service = self.pre_service_name.strip() if self.pre_service_name else None
        if pre_service and not SERVICE_NAME_RE.fullmatch(pre_service):
            raise ValueError(f'Invalid T3_VPN_PRE_SERVICE unit name: {pre_service}')
        allowed_host = (self.allowed_host or parsed.hostname).strip().lower()
        return VpnConfig(
            gateway_url=gateway,
            protocol=self.protocol,
            service_name=self.service_name,
            pre_service_name=pre_service,
            auth_env_path=self.auth_env_path,
            allowed_host=allowed_host,
        )


class Vpn:
    def __init__(self, config=None):
        self.config = (config or VpnConfig()).validated()
        self.lock = threading.RLock()
        self.state = 'idle' if self.config.enabled else 'disabled'
        self.message = None if self.config.enabled else 'VPN integration is not configured'
        self.updated = now_iso()
        self.operation = None
        self.owner = None
        self.process = None
        self.worker = None
        self.cancelled = False
        self.cancellable = False
        self.last_login = 0.0

    @property
    def enabled(self):
        return self.config.enabled

    def _require_enabled(self):
        if not self.enabled:
            raise Failure(501, 'VPN integration is disabled (set T3_VPN_GATEWAY_URL to enable)')

    def unit(self, action):
        return subprocess.run(
            ['/usr/bin/systemctl', action, self.config.service_name],
            capture_output=True,
            timeout=60,
        )

    def active(self):
        if not self.enabled:
            return False
        return (
            subprocess.run(
                ['/usr/bin/systemctl', 'is-active', '--quiet', self.config.service_name],
                timeout=3,
            ).returncode
            == 0
        )

    def set_state(self, state, message=None):
        self.state = state
        self.message = message
        self.updated = now_iso()

    def status(self):
        if not self.enabled:
            return {
                'enabled': False,
                'state': 'disabled',
                'operationId': None,
                'message': 'VPN integration is not configured',
                'updatedAt': self.updated,
                'connected': False,
            }
        connected = self.active()
        with self.lock:
            if self.state not in ('authenticating', 'disconnecting'):
                if connected and self.state != 'connected':
                    self.set_state('connected')
                elif not connected and self.state == 'connected':
                    self.set_state('idle', 'VPN disconnected. Re-authentication is required to reconnect')
            return {
                'enabled': True,
                'state': self.state,
                'operationId': self.operation,
                'message': self.message,
                'updatedAt': self.updated,
                'connected': connected,
            }

    def login(self, owner, username, password):
        self._require_enabled()
        if not isinstance(username, str) or not username.strip() or len(username) > 128 or any(ord(c) < 32 for c in username):
            raise Failure(400, 'Invalid username')
        if not isinstance(password, str) or not password or len(password) > 4096 or any(ch in password for ch in ('\n', '\r', '\x00')):
            raise Failure(400, 'Invalid password')
        if self.active():
            raise Failure(409, 'VPN is already connected')
        with self.lock:
            if self.state in ('authenticating', 'disconnecting') or (self.worker and self.worker.is_alive()):
                raise Failure(409, 'Another VPN operation is already in progress')
            if time.monotonic() - self.last_login < 15:
                raise Failure(429, 'Please wait before retrying VPN login')
            self.last_login = time.monotonic()
            self.operation = uuid.uuid4().hex
            self.owner = owner
            self.cancelled = False
            self.cancellable = True
            self.set_state('authenticating', 'Authenticating. Approve the MFA push notification if prompted')
            self.worker = threading.Thread(
                target=self.authenticate,
                args=(username.strip(), password),
                daemon=True,
            )
            self.worker.start()
        return self.status()

    def authenticate(self, username, password):
        self._require_enabled()
        try:
            if self.config.pre_service_name:
                subprocess.run(
                    ['/usr/bin/systemctl', 'start', self.config.pre_service_name],
                    capture_output=True,
                    timeout=15,
                    check=True,
                )
            with self.lock:
                if self.cancelled:
                    return
                self.process = subprocess.Popen(
                    [
                        '/usr/sbin/openconnect',
                        f'--protocol={self.config.protocol}',
                        '--authenticate',
                        '--passwd-on-stdin',
                        f'--user={username}',
                        self.config.gateway_url,
                    ],
                    stdin=subprocess.PIPE,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    start_new_session=True,
                )
                process = self.process
            try:
                output, _ = process.communicate((password + '\n').encode('utf-8'), timeout=120)
            finally:
                password = None

            with self.lock:
                if self.cancelled:
                    return
                self.process = None
                if process.returncode:
                    raise Failure(400, 'VPN authentication failed. Check credentials and MFA confirmation')
                fields = {}
                for line in output.decode('utf-8', errors='replace').splitlines():
                    if '=' not in line:
                        continue
                    key, raw_value = line.split('=', 1)
                    if key in ('COOKIE', 'CONNECT_URL', 'FINGERPRINT', 'RESOLVE', 'HOST'):
                        parts = shlex.split(raw_value)
                        if len(parts) == 1:
                            fields[key] = parts[0]
                connect_host = urlparse(fields.get('CONNECT_URL', '')).hostname
                if (
                    not all(fields.get(k) for k in ('COOKIE', 'CONNECT_URL', 'FINGERPRINT'))
                    or not connect_host
                    or connect_host.lower() != self.config.allowed_host
                ):
                    raise Failure(400, 'VPN gateway returned an unexpected redirect host or incomplete session')

                auth_path = Path(self.config.auth_env_path)
                auth_path.parent.mkdir(mode=0o750, parents=True, exist_ok=True)
                fd, temp_path = tempfile.mkstemp(dir=auth_path.parent, prefix='.t3-vpn-auth-')
                try:
                    with os.fdopen(fd, 'w', encoding='utf-8') as handle:
                        handle.write(''.join(f'{k}={shlex.quote(v)}\n' for k, v in fields.items()))
                        os.fchmod(handle.fileno(), 0o600)
                        handle.flush()
                    os.replace(temp_path, auth_path)
                finally:
                    Path(temp_path).unlink(missing_ok=True)

                output = None
                fields = None
                self.cancellable = False
                self.set_state('authenticating', 'Starting VPN tunnel')

            result = self.unit('restart')
            with self.lock:
                if result.returncode == 0:
                    self.set_state('connected')
                else:
                    self.set_state('error', 'Authentication succeeded, but VPN service failed to start')
        except subprocess.TimeoutExpired:
            self.stop_auth()
            with self.lock:
                if not self.cancelled:
                    self.set_state('error', 'VPN login or MFA approval timed out')
        except Failure as err:
            self.stop_auth()
            with self.lock:
                if not self.cancelled:
                    self.set_state('error', err.message)
        except Exception:
            self.stop_auth()
            with self.lock:
                if not self.cancelled:
                    self.set_state('error', 'Failed to establish VPN connection')
        finally:
            password = None
            with self.lock:
                self.process = None

    def stop_auth(self):
        with self.lock:
            proc = self.process
        if proc and proc.poll() is None:
            try:
                os.killpg(proc.pid, signal.SIGTERM)
                proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                os.killpg(proc.pid, signal.SIGKILL)
                proc.wait(timeout=3)
            except ProcessLookupError:
                pass

    def cancel(self, owner, operation):
        self._require_enabled()
        with self.lock:
            if self.owner != owner:
                raise Failure(403, 'Operation belongs to another session')
            if operation != self.operation or self.state != 'authenticating' or not self.cancellable:
                raise Failure(409, 'This login attempt can no longer be cancelled')
            self.cancelled = True
        self.stop_auth()
        with self.lock:
            self.set_state('idle', 'VPN login cancelled')
        return self.status()

    def disconnect(self):
        self._require_enabled()
        with self.lock:
            if self.state in ('authenticating', 'disconnecting'):
                raise Failure(409, 'Wait for the current VPN operation to finish')
            self.set_state('disconnecting', 'Disconnecting VPN')

        def finish():
            try:
                result = self.unit('stop')
                with self.lock:
                    if result.returncode == 0:
                        self.set_state('idle')
                    else:
                        self.set_state('error', 'Failed to stop VPN service')
            except Exception:
                with self.lock:
                    self.set_state('error', 'Failed to stop VPN service')

        threading.Thread(target=finish, daemon=True).start()
        return self.status()


class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, *args):
        pass

    def respond(self, status, data):
        raw = json.dumps(data, ensure_ascii=False).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Length', str(len(raw)))
        self.send_header('Connection', 'close')
        self.end_headers()
        self.wfile.write(raw)
        self.close_connection = True

    def dispatch(self, method):
        try:
            self.connection.settimeout(5)
            owner = self.headers.get('X-Tools-Owner', '')
            if not owner or len(owner) > 128:
                raise Failure(403, 'Missing request owner')
            if '?' in self.path:
                raise Failure(400, 'Query parameters are not supported')
            data = {}
            if method == 'POST':
                length = int(self.headers.get('Content-Length', '0'))
                if not 0 < length <= LIMIT * 2:
                    raise Failure(400, 'Invalid request payload size')
                data = json.loads(self.rfile.read(length))
                if not isinstance(data, dict):
                    raise Failure(400, 'Expected a JSON object')

            vpn, hosts = self.server.vpn, self.server.hosts
            status = 200
            if method == 'GET' and self.path == '/vpn/status':
                result = vpn.status()
            elif method == 'GET' and self.path == '/hosts':
                result = hosts.snapshot()
            elif method == 'POST' and self.path == '/vpn/login':
                result = vpn.login(owner, data.get('username'), data.get('password'))
                data.clear()
                status = 202
            elif method == 'POST' and self.path == '/vpn/cancel':
                result = vpn.cancel(owner, data.get('operationId'))
            elif method == 'POST' and self.path == '/vpn/disconnect':
                result = vpn.disconnect()
            elif method == 'POST' and self.path == '/hosts/preview':
                result = hosts.preview(data.get('content'), data.get('expectedVersion'))
            elif method == 'POST' and self.path == '/hosts/apply':
                result = hosts.apply(data.get('content'), data.get('expectedVersion'))
            elif method == 'POST' and self.path == '/hosts/rollback':
                result = hosts.rollback(data.get('backupId'), data.get('expectedVersion'))
            else:
                raise Failure(404, 'Operation not found')
            self.respond(status, result)
        except Failure as err:
            self.respond(err.status, {'error': err.message})
        except (ValueError, UnicodeError):
            self.respond(400, {'error': 'Invalid request'})
        except Exception:
            self.respond(503, {'error': 'Tools helper temporarily unavailable'})

    def do_GET(self):
        self.dispatch('GET')

    def do_POST(self):
        self.dispatch('POST')


class Server(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True

    def verify_request(self, request, address):
        _, uid, _ = struct.unpack('3i', request.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
        return uid in (0, self.allowed_uid)


def notify_systemd_ready():
    notify = os.environ.get('NOTIFY_SOCKET')
    if not notify:
        return
    address = '\0' + notify[1:] if notify.startswith('@') else notify
    with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as ready:
        ready.connect(address)
        ready.sendall(b'READY=1')


def build_vpn_config_from_env():
    return VpnConfig(
        gateway_url=os.environ.get('T3_VPN_GATEWAY_URL') or None,
        protocol=os.environ.get('T3_VPN_PROTOCOL', 'anyconnect'),
        service_name=os.environ.get('T3_VPN_SERVICE', 't3-openconnect-vpn.service'),
        pre_service_name=os.environ.get('T3_VPN_PRE_SERVICE') or None,
        auth_env_path=os.environ.get('T3_VPN_AUTH_ENV', '/run/t3-vps-vpn/auth.env'),
        allowed_host=os.environ.get('T3_VPN_ALLOWED_HOST') or None,
    )


def main():
    os.umask(0o077)
    user_name = os.environ.get('T3_TOOLS_USER', pwd.getpwuid(os.getuid()).pw_name)
    user = pwd.getpwnam(user_name)
    socket_path = Path(os.environ.get('T3_TOOLS_SOCKET', '/run/t3-vps-tools/helper.sock'))
    state_dir = Path(os.environ.get('T3_TOOLS_STATE_DIR', '/var/lib/t3-vps-tools'))
    hosts_path = Path(os.environ.get('T3_TOOLS_HOSTS_PATH', '/etc/hosts'))
    protected_marker = os.environ.get('T3_TOOLS_PROTECTED_MARKER', '# BEGIN t3-vps-tools managed')

    socket_path.parent.mkdir(mode=0o750, parents=True, exist_ok=True)
    if os.geteuid() == 0:
        os.chown(socket_path.parent, 0, user.pw_gid)
    socket_path.parent.chmod(0o750)
    if socket_path.exists():
        socket_path.unlink()

    server = Server(str(socket_path), Handler)
    server.allowed_uid = user.pw_uid
    server.hosts = Hosts(hosts_path, state_dir, protected_marker=protected_marker)
    server.vpn = Vpn(build_vpn_config_from_env())

    if os.geteuid() == 0:
        os.chown(socket_path, 0, user.pw_gid)
    socket_path.chmod(0o660)

    notify_systemd_ready()
    server.serve_forever()


if __name__ == '__main__':
    main()
