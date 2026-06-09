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
import { runProvision, runRemove, runTeardown } from './provision.js';
import { upsertARecord, deleteARecord, listRecords } from './route53.js';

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

// Fetch the subdomain's DNS records from Route 53. Returns every record set
// (any type) for the FQDN — usually the A record, but also any AAAA/CNAME/TXT
// etc. Independent of nginx provisioning, like the other DNS routes.
router.get('/subdomains/:subdomain/dns', async (req, res, next) => {
  try {
    const result = validateSubdomain(req.params.subdomain);
    if (!result.ok) return res.status(400).json({ error: result.error });

    const fqdn = fqdnFor(result.subdomain);
    const sets = await listRecords(fqdn);
    if (sets.length === 0) {
      return res.status(404).json({ error: `no DNS records found for ${fqdn}` });
    }

    const records = sets.map((r) => ({
      name: fqdn,
      type: r.Type,
      ttl: r.TTL ?? null,
      values: (r.ResourceRecords || []).map((rr) => rr.Value),
      alias: r.AliasTarget ? r.AliasTarget.DNSName : undefined,
    }));

    res.json({ fqdn, records });
  } catch (err) {
    next(err);
  }
});

// Fully decommission a subdomain: remove the nginx config (+ reload) AND delete
// its Route 53 A record, in a single background job. Returns 202 + a job to
// poll. Unlike DELETE /subdomains/:subdomain, this also cleans up DNS.
router.delete('/subdomains/:subdomain/all', async (req, res, next) => {
  try {
    const result = validateSubdomain(req.params.subdomain);
    if (!result.ok) return res.status(400).json({ error: result.error });

    const { subdomain } = result;
    const fqdn = fqdnFor(subdomain);

    const active = activeJobFor(fqdn);
    if (active) {
      return res.status(409).json({ error: `a job is already running for ${fqdn}`, job: active });
    }

    const job = createJob({ subdomain, fqdn, action: 'teardown' });
    runTeardown(job.id, subdomain);

    res
      .status(202)
      .location(`/jobs/${job.id}`)
      .json({ message: `tearing down ${fqdn} (config + dns)`, job });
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
