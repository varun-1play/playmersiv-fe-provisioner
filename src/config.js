// Central configuration, all overridable via environment variables.
// Defaults mirror the existing default.conf / docker-compose layout.

const bool = (v, dflt) => (v === undefined ? dflt : /^(1|true|yes|on)$/i.test(v));

export const config = {
  // HTTP server
  port: parseInt(process.env.PORT || '8080', 10),
  host: process.env.HOST || '0.0.0.0',

  // Optional bearer token. When set, every request must send
  // `Authorization: Bearer <API_KEY>`. Leave unset to disable auth.
  apiKey: process.env.API_KEY || '',

  // Base domain that subdomains are appended to: <subdomain>.<baseDomain>
  baseDomain: process.env.BASE_DOMAIN || 'playmersiv.live',

  // Upstream every new subdomain proxies to (must exist in default.conf).
  upstream: process.env.UPSTREAM || 'core_fe_backend',

  // Directory (inside this process) where per-subdomain .conf files are written.
  // Must be the same path nginx loads its conf.d from (bind/volume mounted).
  nginxConfDir: process.env.NGINX_CONF_DIR || '/etc/nginx/conf.d',

  // ACME webroot path *as nginx sees it* (used inside the config templates).
  certbotWebrootPath: process.env.CERTBOT_WEBROOT_PATH || '/var/www/certbot',

  // Let's Encrypt live dir *as nginx sees it* (used inside the config templates).
  letsencryptLivePath: process.env.LETSENCRYPT_LIVE_PATH || '/etc/letsencrypt/live',

  // --- nginx reload (docker exec) ---
  // Name/id of the running nginx container. Empty => run nginx on the host.
  // Uses ?? so an explicitly empty value disables container mode; only an
  // entirely unset variable falls back to the default.
  nginxContainer: process.env.NGINX_CONTAINER ?? 'nginx',

  // --- certbot (docker run) ---
  certbotImage: process.env.CERTBOT_IMAGE || 'certbot/certbot',
  // Docker volumes (named volume or host path) mounted into the certbot container.
  // These MUST be the same volumes nginx uses for the webroot and certs.
  certbotWebrootVolume: process.env.CERTBOT_WEBROOT_VOLUME || 'certbot_www',
  certbotLetsencryptVolume: process.env.CERTBOT_LETSENCRYPT_VOLUME || 'letsencrypt',
  // Extra raw args inserted into `docker run` (e.g. "--network mynet"). Space-split.
  certbotDockerExtraArgs: (process.env.CERTBOT_DOCKER_EXTRA_ARGS || '').trim(),

  // Let's Encrypt account email (required for issuance).
  certbotEmail: process.env.CERTBOT_EMAIL || '',
  // Use the Let's Encrypt staging environment (untrusted certs, high rate limits).
  certbotStaging: bool(process.env.CERTBOT_STAGING, false),
  // Key type for issued certs. Matches the existing renewals (ecdsa). Set to ''
  // to use certbot's default. Valid: 'ecdsa' | 'rsa' | ''.
  certbotKeyType: process.env.CERTBOT_KEY_TYPE ?? 'ecdsa',

  // --- AWS Route 53 (DNS) ---
  // Region for the SDK client. Route 53 itself is global, but the SDK requires a
  // region to be set. Credentials come from the standard AWS chain (env vars
  // AWS_ACCESS_KEY_ID/AWS_SECRET_ACCESS_KEY, or an attached IAM role).
  awsRegion: process.env.AWS_REGION || 'us-east-1',
  // Hosted zone that holds baseDomain's records. Required for the DNS routes.
  route53HostedZoneId: process.env.ROUTE53_HOSTED_ZONE_ID || '',
  // Public IP that subdomain A records point at (this nginx host). Used as the
  // default record value when the request doesn't specify one.
  serverPublicIp: process.env.SERVER_PUBLIC_IP || '',
  // TTL (seconds) for records the API creates.
  dnsRecordTtl: parseInt(process.env.DNS_RECORD_TTL || '300', 10),

  // Command timeouts (ms)
  reloadTimeoutMs: parseInt(process.env.RELOAD_TIMEOUT_MS || '30000', 10),
  certbotTimeoutMs: parseInt(process.env.CERTBOT_TIMEOUT_MS || '180000', 10),

  // Where to persist the job store so status survives restarts.
  jobStoreFile: process.env.JOB_STORE_FILE || '/var/lib/nginx-subdomain-api/jobs.json',
};

export function fqdnFor(subdomain) {
  return `${subdomain}.${config.baseDomain}`;
}
