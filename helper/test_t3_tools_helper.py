import importlib.util
import os
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('t3_tools_helper', Path(__file__).with_name('t3_tools_helper.py'))
helper = importlib.util.module_from_spec(spec)
spec.loader.exec_module(helper)


class HostsFixture(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.path = self.root / 'hosts'
        self.initial = (
            '127.0.0.1 localhost\n'
            '127.0.1.1 vps-node\n'
            '192.0.2.10 vps-node\n'
            '::1 localhost ip6-localhost\n'
            '# BEGIN t3-vps-tools managed\n'
            '# custom entries\n'
            '10.20.30.40 app.internal alias.internal # comment\n'
        )
        self.path.write_text(self.initial, encoding='utf-8')
        self.path.chmod(0o640)
        self.hosts = helper.Hosts(self.path, self.root / 'state')

    def tearDown(self):
        self.temp.cleanup()


class HostsTests(HostsFixture):
    def test_roundtrip_preserves_comments_aliases_and_protected_lines(self):
        snapshot = self.hosts.snapshot()
        self.assertIn('127.0.0.1 localhost', snapshot['protectedLines'])
        self.assertIn('192.0.2.10 vps-node', snapshot['protectedLines'])
        self.assertFalse(self.hosts.apply(snapshot['content'], snapshot['version'])['changed'])
        self.assertEqual(self.path.read_text(encoding='utf-8'), self.initial)
        self.assertEqual(self.hosts.backups(), [])

    def test_default_system_protection_without_marker(self):
        plain_path = self.root / 'hosts-plain'
        plain_path.write_text(
            '127.0.0.1 localhost\n'
            '203.0.113.5 custom-box\n'
            '10.0.0.2 api.local\n',
            encoding='utf-8',
        )
        hosts = helper.Hosts(plain_path, self.root / 'state-plain', protected_marker='# NOPE', system_hostname='custom-box')
        self.assertEqual(hosts.protected, ['127.0.0.1 localhost', '203.0.113.5 custom-box'])

    def test_apply_and_versioned_rollback(self):
        version = self.hosts.snapshot()['version']
        updated = self.initial + '2001:db8::123 ipv6.internal\n'
        preview = self.hosts.preview(updated, version)
        self.assertTrue(preview['changed'])
        self.assertEqual(self.path.read_text(encoding='utf-8'), self.initial)

        result = self.hosts.apply(updated, version)
        self.assertEqual(self.path.read_text(encoding='utf-8'), updated)
        self.assertEqual(self.path.stat().st_mode & 0o777, 0o640)

        with self.assertRaises(helper.Failure) as err:
            self.hosts.rollback(result['backups'][0]['id'], version)
        self.assertEqual(err.exception.status, 409)

        self.hosts.rollback(result['backups'][0]['id'], result['version'])
        self.assertEqual(self.path.read_text(encoding='utf-8'), self.initial)

    def test_conflict_does_not_overwrite_external_change(self):
        version = self.hosts.snapshot()['version']
        self.path.write_text(self.initial + '# external\n', encoding='utf-8')
        with self.assertRaises(helper.Failure) as err:
            self.hosts.apply(self.initial + '# draft\n', version)
        self.assertEqual(err.exception.status, 409)
        self.assertIn('# external', self.path.read_text(encoding='utf-8'))

    def test_invalid_ip_name_conflict_and_protected_line_rejection(self):
        bad_cases = [
            self.initial + '999.1.2.3 bad.test\n',
            self.initial + '10.0.0.1 a.-bad\n',
            self.initial + '10.0.0.1 app.internal\n',
            self.initial.replace('127.0.0.1 localhost', '127.0.0.2 localhost'),
        ]
        for text in bad_cases:
            with self.subTest(text=text), self.assertRaises(helper.Failure):
                self.hosts.validate(text)

    def test_backup_rotation_and_path_traversal(self):
        for idx in range(12):
            version = self.hosts.snapshot()['version']
            self.hosts.apply(self.initial + f'# revision {idx}\n', version)
        self.assertEqual(len(self.hosts.backups()), 10)
        for p in (self.root / 'state').glob('*.hosts'):
            self.assertEqual(p.stat().st_mode & 0o777, 0o600)
        with self.assertRaises(helper.Failure):
            self.hosts.rollback('../../etc/passwd', self.hosts.snapshot()['version'])

    def test_failed_replace_keeps_original_file(self):
        version = self.hosts.snapshot()['version']
        with patch.object(helper.os, 'replace', side_effect=OSError('read only')):
            with self.assertRaises(OSError):
                self.hosts.apply(self.initial + '# next\n', version)
        self.assertEqual(self.path.read_text(encoding='utf-8'), self.initial)
        self.assertFalse(list(self.root.glob('.t3-hosts-*')))

    def test_symlink_not_followed(self):
        target = self.root / 'other'
        self.path.rename(target)
        self.path.symlink_to(target)
        with self.assertRaises(OSError):
            self.hosts.read_file()


class VpnTests(unittest.TestCase):
    def test_disabled_mode_returns_501_for_mutations(self):
        vpn = helper.Vpn(helper.VpnConfig())
        status = vpn.status()
        self.assertFalse(status['enabled'])
        self.assertEqual(status['state'], 'disabled')
        for call in (
            lambda: vpn.login('owner', 'alice', 'secret'),
            lambda: vpn.cancel('owner', 'op'),
            lambda: vpn.disconnect(),
        ):
            with self.assertRaises(helper.Failure) as err:
                call()
            self.assertEqual(err.exception.status, 501)

    def test_cancel_checks_owner_and_operation(self):
        vpn = helper.Vpn(helper.VpnConfig(gateway_url='https://vpn.example.com/GROUP'))
        vpn.active = lambda: False
        vpn.owner = 'owner'
        vpn.operation = 'operation'
        vpn.state = 'authenticating'
        vpn.cancellable = True
        for owner, operation, status in [('other', 'operation', 403), ('owner', 'old', 409)]:
            with self.assertRaises(helper.Failure) as err:
                vpn.cancel(owner, operation)
            self.assertEqual(err.exception.status, status)
        self.assertEqual(vpn.cancel('owner', 'operation')['state'], 'idle')

    def test_input_and_busy_validation(self):
        vpn = helper.Vpn(helper.VpnConfig(gateway_url='https://vpn.example.com/GROUP'))
        vpn.active = lambda: False
        for username, password in [('', 'secret'), ('user\nname', 'secret'), ('user', 'secret\n')]:
            with self.assertRaises(helper.Failure):
                vpn.login('owner', username, password)
        vpn.state = 'authenticating'
        with self.assertRaises(helper.Failure) as err:
            vpn.login('owner', 'user', 'secret')
        self.assertEqual(err.exception.status, 409)

    def test_password_uses_stdin_and_rejects_mismatched_redirect_host(self):
        with tempfile.TemporaryDirectory() as tmp:
            session = Path(tmp) / 'auth.env'
            vpn = helper.Vpn(
                helper.VpnConfig(
                    gateway_url='https://vpn.example.com/GROUP',
                    auth_env_path=str(session),
                )
            )
            vpn.active = lambda: False
            vpn.unit = lambda action: SimpleNamespace(returncode=0)

            process = unittest.mock.Mock()
            process.returncode = 0
            process.communicate.return_value = (
                b"COOKIE='session-cookie'\nCONNECT_URL='https://vpn.example.com/'\nFINGERPRINT='pin-sha256:test'\n",
                b'',
            )

            with patch.object(helper.subprocess, 'Popen', return_value=process) as spawn:
                vpn.authenticate('alice', 'never-store-this-password')

            self.assertEqual(vpn.state, 'connected')
            self.assertIn('--passwd-on-stdin', spawn.call_args.args[0])
            self.assertNotIn('never-store-this-password', ' '.join(spawn.call_args.args[0]))
            self.assertEqual(process.communicate.call_args.args[0], b'never-store-this-password\n')
            self.assertNotIn('never-store-this-password', session.read_text(encoding='utf-8'))
            self.assertEqual(session.stat().st_mode & 0o777, 0o600)

            evil_session = Path(tmp) / 'evil-auth.env'
            vpn_evil = helper.Vpn(
                helper.VpnConfig(
                    gateway_url='https://vpn.example.com/GROUP',
                    auth_env_path=str(evil_session),
                )
            )
            vpn_evil.active = lambda: False
            bad_proc = unittest.mock.Mock()
            bad_proc.returncode = 0
            bad_proc.communicate.return_value = (
                b"COOKIE='c'\nCONNECT_URL='https://evil.example.net/'\nFINGERPRINT='fp'\n",
                b'',
            )
            with patch.object(helper.subprocess, 'Popen', return_value=bad_proc):
                vpn_evil.authenticate('alice', 'secret')
            self.assertEqual(vpn_evil.state, 'error')
            self.assertFalse(evil_session.exists())


if __name__ == '__main__':
    unittest.main()
