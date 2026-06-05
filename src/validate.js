// Subdomain validation. We accept a single DNS label (no dots) so the API
// fully controls the resulting FQDN: <label>.<baseDomain>.

// RFC 1123 label: 1-63 chars, a-z 0-9 and hyphen, not starting/ending with hyphen.
const LABEL_RE = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;

// Labels we never allow to be created/overwritten via the API.
const RESERVED = new Set(['www', 'mail', 'ns', 'ns1', 'ns2', '_dmarc']);

export function normalizeSubdomain(input) {
  if (typeof input !== 'string') return '';
  return input.trim().toLowerCase();
}

export function validateSubdomain(input) {
  const subdomain = normalizeSubdomain(input);
  if (!subdomain) return { ok: false, error: 'subdomain is required' };
  if (subdomain.includes('.')) {
    return { ok: false, error: 'subdomain must be a single label without dots' };
  }
  if (!LABEL_RE.test(subdomain)) {
    return {
      ok: false,
      error:
        'subdomain must be 1-63 chars: lowercase letters, digits, hyphens; not starting/ending with a hyphen',
    };
  }
  if (RESERVED.has(subdomain)) {
    return { ok: false, error: `subdomain "${subdomain}" is reserved` };
  }
  return { ok: true, subdomain };
}

// IPv4 dotted-quad, each octet 0-255. Used to validate A-record targets before
// they're handed to Route 53.
const IPV4_RE = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

export function validateIpv4(input) {
  const ip = typeof input === 'string' ? input.trim() : '';
  if (!ip) return { ok: false, error: 'ip is required' };
  if (!IPV4_RE.test(ip)) return { ok: false, error: 'ip must be a valid IPv4 address' };
  return { ok: true, ip };
}
