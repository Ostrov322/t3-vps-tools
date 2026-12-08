import type { HostsEntry, HostsValidationIssue } from '@shared/types';

function parseFields(raw: string) {
  const hash = raw.indexOf('#');
  const parts = (hash < 0 ? raw : raw.slice(0, hash)).trim().split(/\s+/).filter(Boolean);
  return {
    ip: parts[0] || '',
    aliases: parts.slice(1),
    comment: hash < 0 ? null : raw.slice(hash + 1).trim(),
  };
}

export function validIp(ip: string): boolean {
  if (!ip.includes(':')) {
    return (
      /^(?:\d{1,3}\.){3}\d{1,3}$/.test(ip) &&
      ip.split('.').every((part) => Number(part) <= 255 && String(Number(part)) === part)
    );
  }
  try {
    return new URL(`http://[${ip}]/`).hostname.startsWith('[');
  } catch {
    return false;
  }
}

/** Parses hosts lines while keeping original formatting metadata for round-trip serialization. */
export function parseHostsContent(
  content: string,
  protectedLines: string[] = [],
): { entries: HostsEntry[]; issues: HostsValidationIssue[] } {
  const issues: HostsValidationIssue[] = [];
  const seen = new Map<string, { ip: string; protected: boolean }>();

  const entries = content.split('\n').map((raw, index) => {
    const lineNumber = index + 1;
    const parsed = parseFields(raw);
    const isProtected = protectedLines.includes(raw);

    if (parsed.ip && !validIp(parsed.ip)) {
      issues.push({ lineNumber, code: 'invalid_ip' });
    }
    if (parsed.ip && parsed.aliases.length === 0) {
      issues.push({ lineNumber, code: 'missing_alias' });
    }

    for (const alias of parsed.aliases) {
      const key = `${alias.toLowerCase().replace(/\.$/, '')}:${parsed.ip.includes(':') ? 6 : 4}`;
      const previous = seen.get(key);
      if (previous && previous.ip !== parsed.ip && !(previous.protected && isProtected)) {
        issues.push({ lineNumber, code: 'conflict', alias });
      }
      seen.set(key, { ip: parsed.ip, protected: isProtected });
    }

    return { lineNumber, ...parsed, isProtected, raw };
  });

  return { entries, issues };
}

/** Serializes entries back to text, retaining unmodified lines byte-for-byte. */
export function serializeHostsEntries(entries: HostsEntry[]): string {
  return entries
    .map((entry) => {
      const original = parseFields(entry.raw);
      if (
        original.ip === entry.ip &&
        original.aliases.join(' ') === entry.aliases.join(' ') &&
        original.comment === entry.comment
      ) {
        return entry.raw;
      }
      if (!entry.ip && entry.aliases.length === 0) {
        return entry.comment === null ? '' : `# ${entry.comment}`;
      }
      return `${entry.ip}\t${entry.aliases.join(' ')}${entry.comment ? ` # ${entry.comment}` : ''}`;
    })
    .join('\n');
}
