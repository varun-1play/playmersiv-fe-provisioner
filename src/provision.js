import { fqdnFor } from './config.js';
import { httpOnlyConfig, fullConfig } from './templates.js';
import { writeConfig, removeConfig, testAndReload } from './nginx.js';
import { issueCertificate } from './certbot.js';
import { deleteARecord } from './route53.js';
import { JobStatus, updateJob, addStep } from './jobs.js';

function errInfo(err) {
  const out = [err.message, err.stderr, err.stdout].filter(Boolean).join('\n').trim();
  return out || String(err);
}

// Background provisioning pipeline for a subdomain. Each phase updates the job
// so callers can poll GET /jobs/:id. On failure during cert issuance the partial
// HTTP config is rolled back so the state stays clean for a retry.
export async function runProvision(jobId, subdomain) {
  const fqdn = fqdnFor(subdomain);
  try {
    // 1. HTTP-only config: lets certbot reach the ACME challenge.
    updateJob(jobId, { status: JobStatus.WRITING_HTTP });
    await writeConfig(fqdn, httpOnlyConfig(fqdn));
    addStep(jobId, 'wrote_http_config');

    updateJob(jobId, { status: JobStatus.RELOADING });
    await testAndReload();
    addStep(jobId, 'reloaded_nginx_http');

    // 2. Obtain the Let's Encrypt certificate.
    updateJob(jobId, { status: JobStatus.ISSUING_CERT });
    const certOut = await issueCertificate(fqdn);
    addStep(jobId, 'issued_certificate', certOut.slice(-2000));

    // 3. Swap in the full config (adds the HTTPS server block) and reload.
    updateJob(jobId, { status: JobStatus.WRITING_FULL });
    await writeConfig(fqdn, fullConfig(fqdn));
    addStep(jobId, 'wrote_full_config');

    updateJob(jobId, { status: JobStatus.RELOADING });
    await testAndReload();
    addStep(jobId, 'reloaded_nginx_https');

    updateJob(jobId, { status: JobStatus.COMPLETED, error: null });
  } catch (err) {
    const detail = errInfo(err);
    addStep(jobId, 'error', detail);
    // Roll back the partial config so a retry starts clean.
    try {
      await removeConfig(fqdn);
      await testAndReload();
      addStep(jobId, 'rolled_back_config');
    } catch (cleanupErr) {
      addStep(jobId, 'rollback_failed', errInfo(cleanupErr));
    }
    updateJob(jobId, { status: JobStatus.FAILED, error: detail });
  }
}

// Background removal pipeline: delete the config and reload nginx.
export async function runRemove(jobId, subdomain) {
  const fqdn = fqdnFor(subdomain);
  try {
    updateJob(jobId, { status: JobStatus.RELOADING });
    const removed = await removeConfig(fqdn);
    addStep(jobId, removed ? 'removed_config' : 'config_absent');
    await testAndReload();
    addStep(jobId, 'reloaded_nginx');
    updateJob(jobId, { status: JobStatus.COMPLETED, error: null });
  } catch (err) {
    const detail = errInfo(err);
    addStep(jobId, 'error', detail);
    updateJob(jobId, { status: JobStatus.FAILED, error: detail });
  }
}

// Background teardown pipeline: remove the nginx config + reload, then delete
// the subdomain's Route 53 A record. Combines runRemove with DNS cleanup so a
// single job fully decommissions a subdomain.
export async function runTeardown(jobId, subdomain) {
  const fqdn = fqdnFor(subdomain);
  try {
    updateJob(jobId, { status: JobStatus.RELOADING });
    const removed = await removeConfig(fqdn);
    addStep(jobId, removed ? 'removed_config' : 'config_absent');
    await testAndReload();
    addStep(jobId, 'reloaded_nginx');

    const change = await deleteARecord(fqdn, 'A');
    addStep(
      jobId,
      change ? 'deleted_dns_record' : 'dns_record_absent',
      change ? change.Id : null,
    );

    updateJob(jobId, { status: JobStatus.COMPLETED, error: null });
  } catch (err) {
    const detail = errInfo(err);
    addStep(jobId, 'error', detail);
    updateJob(jobId, { status: JobStatus.FAILED, error: detail });
  }
}
