import { describe, expect, it } from 'vitest';

import { parseHostsContent, serializeHostsEntries, validIp } from '@/utils/hostsParser';

describe('parseHostsContent', () => {
  it('parses IPv4 lines with aliases and comments', () => {
    const { entries, issues } = parseHostsContent('127.0.0.1 localhost # local machine');
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      lineNumber: 1,
      ip: '127.0.0.1',
      aliases: ['localhost'],
      comment: 'local machine',
      isProtected: false,
    });
    expect(issues).toHaveLength(0);
  });

  it('parses IPv6 lines with multiple aliases', () => {
    const { entries, issues } = parseHostsContent('::1 localhost ip6-localhost ip6-loopback');
    expect(entries[0]?.aliases).toEqual(['localhost', 'ip6-localhost', 'ip6-loopback']);
    expect(issues).toHaveLength(0);
  });

  it('marks protected lines and preserves comments', () => {
    const content = '# header\n127.0.0.1 localhost';
    const { entries } = parseHostsContent(content, ['127.0.0.1 localhost']);
    expect(entries[0]?.isProtected).toBe(false);
    expect(entries[0]?.comment).toBe('header');
    expect(entries[1]?.isProtected).toBe(true);
  });

  it('reports duplicate conflicting aliases and invalid IPs', () => {
    const conflict = parseHostsContent('127.0.0.1 localhost\n127.0.1.1 localhost');
    expect(conflict.issues).toContainEqual({ lineNumber: 2, code: 'conflict', alias: 'localhost' });

    const invalid = parseHostsContent('not-an-ip app.local');
    expect(invalid.issues).toContainEqual({ lineNumber: 1, code: 'invalid_ip' });

    expect(validIp('10.0.0.1')).toBe(true);
    expect(validIp('2001:db8::1')).toBe(true);
    expect(validIp('999.0.0.1')).toBe(false);
  });
});

describe('serializeHostsEntries', () => {
  it('round-trips unmodified content byte-for-byte including whitespace and comments', () => {
    const content = '# comment\n\n  127.0.0.1\tlocalhost   # spacing';
    const { entries } = parseHostsContent(content);
    expect(serializeHostsEntries(entries)).toBe(content);
  });
});
