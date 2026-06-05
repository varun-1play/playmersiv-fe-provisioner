import express from 'express';
import { config, fqdnFor } from './config.js';
import { validateSubdomain, validateIpv4 } from './validate.js';
import { configExists, listConfigs } from './nginx.js';
import {
  createJob,
  getJob,
  listJobs,
  activeJobFor,
  JobStatus,
} from './jobs.js';
import { runProvision, runRemove } from './provision.js';
import { upsertARecord, deleteARecord } from './route53.js';

export const router = express.Router();

router.get('/health', (req, res) => {
  res.json({ status: 'ok', baseDomain: config.baseDomain, upstream: config.upstream });
});

// List provisioned subdomains (config files present in conf.d).
router.get('/subdomains', async (req, res, next) => {
  try {
    const fqdns = await listConfigs();
    res.json({ subdomains: fqdns });
  } catch (err) {
    next(err);
  }
});

// Provision a new subdomain. Returns 202 + a job to poll.
router.post('/subdomains', async (req, res, next) => {
  try {
    const result = validateSubdomain(req.body && req.body.subdomain);
    if (!result.ok) return res.status(400).json({ error: result.error });

    const { subdomain } = result;
    const fqdn = fqdnFor(subdomain);

    const active = activeJobFor(fqdn);
    if (active) {
      return res
        .status(409)
        .json({ error: `provisioning already in progress for ${fqdn}`, job: active });
    }
    if (await configExists(fqdn)) {
      return res.status(409).json({ error: `${fqdn} already exists` });
    }

    const job = createJob({ subdomain, fqdn, action: 'provision' });
    // Fire-and-forget: the work runs in the background, client polls the job.
    runProvision(job.id, subdomain);

    res
      .status(202)
      .location(`/jobs/${job.id}`)
      .json({ message: `provisioning ${fqdn}`, job });
  } catch (err) {
    next(err);
  }
});

// Remove a subdomain's config (cert files are left on disk for reuse).
router.delete('/subdomains/:subdomain', async (req, res, next) => {
  try {
    const result = validateSubdomain(req.params.subdomain);
    if (!result.ok) return res.status(400).json({ error: result.error });

    const { subdomain } = result;
    const fqdn = fqdnFor(subdomain);

    const active = activeJobFor(fqdn);
    if (active) {
      return res.status(409).json({ error: `a job is already running for ${fqdn}`, job: active });
    }
    if (!(await configExists(fqdn))) {
      return res.status(404).json({ error: `${fqdn} not found` });
    }

    const job = createJob({ subdomain, fqdn, action: 'remove' });
    runRemove(job.id, subdomain);

    res.status(202).location(`/jobs/${job.id}`).json({ message: `removing ${fqdn}`, job });
  } catch (err) {
    next(err);
  }
});

// Create/update the Route 53 A record for a subdomain (UPSERT — idempotent).
// Defaults the target to SERVER_PUBLIC_IP; the body may override with { "ip" }.
// This is independent of nginx provisioning, so it doesn't require an existing
// config — you can point DNS before (or without) provisioning.
router.post('/subdomains/:subdomain/dns', async (req, res, next) => {
  try {
    const result = validateSubdomain(req.params.subdomain);
    if (!result.ok) return res.status(400).json({ error: result.error });

    const fqdn = fqdnFor(result.subdomain);

    const provided = req.body && req.body.ip;
    const rawIp = provided || config.serverPublicIp;
    const ipResult = validateIpv4(rawIp);
    if (!ipResult.ok) {
      return res.status(400).json({
        error: provided
          ? ipResult.error
          : 'no ip provided and SERVER_PUBLIC_IP is not configured',
      });
    }

    const change = await upsertARecord(fqdn, ipResult.ip);
    res.json({
      message: `upserted A ${fqdn} -> ${ipResult.ip}`,
      record: { name: fqdn, type: 'A', value: ipResult.ip, ttl: config.dnsRecordTtl },
      change,
    });
  } catch (err) {
    next(err);
  }
});

// Delete the subdomain's A record from Route 53.
router.delete('/subdomains/:subdomain/dns', async (req, res, next) => {
  try {
    const result = validateSubdomain(req.params.subdomain);
    if (!result.ok) return res.status(400).json({ error: result.error });

    const fqdn = fqdnFor(result.subdomain);
    const change = await deleteARecord(fqdn, 'A');
    if (!change) return res.status(404).json({ error: `no A record found for ${fqdn}` });

    res.json({ message: `deleted A ${fqdn}`, change });
  } catch (err) {
    next(err);
  }
});

// Job inspection.
router.get('/jobs', (req, res) => {
  res.json({ jobs: listJobs() });
});

router.get('/jobs/:id', (req, res) => {
  const job = getJob(req.params.id);
  if (!job) return res.status(404).json({ error: 'job not found' });
  res.json({ job });
});

export { JobStatus };
