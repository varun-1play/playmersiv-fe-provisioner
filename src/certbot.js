import { config } from './config.js';
import { run } from './exec.js';

// Issue a certificate for `fqdn` using certbot's webroot plugin, run as a
// throwaway docker container that shares nginx's webroot and letsencrypt volumes.
// Returns certbot's combined output. Throws on failure with output attached.
export async function issueCertificate(fqdn) {
  if (!config.certbotEmail) {
    throw new Error('CERTBOT_EMAIL is not configured; cannot request a certificate');
  }

  const extra = config.certbotDockerExtraArgs
    ? config.certbotDockerExtraArgs.split(/\s+/)
    : [];

  const args = [
    'run',
    '--rm',
    '-v',
    `${config.certbotWebrootVolume}:/var/www/certbot`,
    '-v',
    `${config.certbotLetsencryptVolume}:/etc/letsencrypt`,
    ...extra,
    config.certbotImage,
    'certonly',
    '--webroot',
    '-w',
    '/var/www/certbot',
    '-d',
    fqdn,
    '--email',
    config.certbotEmail,
    '--agree-tos',
    '--no-eff-email',
    '--non-interactive',
    '--keep-until-expiring',
  ];
  if (config.certbotKeyType) args.push('--key-type', config.certbotKeyType);
  if (config.certbotStaging) args.push('--staging');

  const { stdout, stderr } = await run('docker', args, { timeout: config.certbotTimeoutMs });
  return `${stdout}\n${stderr}`.trim();
}
