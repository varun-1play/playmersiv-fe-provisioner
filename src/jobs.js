import { promises as fs } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.js';

// In-memory job store with best-effort JSON persistence so status survives a
// process restart. Jobs are small and few, so we just rewrite the whole file.

const jobs = new Map();

export const JobStatus = {
  PENDING: 'pending',
  WRITING_HTTP: 'writing_http_config',
  ISSUING_CERT: 'issuing_certificate',
  WRITING_FULL: 'writing_full_config',
  RELOADING: 'reloading_nginx',
  COMPLETED: 'completed',
  FAILED: 'failed',
};

async function persist() {
  try {
    await fs.mkdir(path.dirname(config.jobStoreFile), { recursive: true });
    const data = JSON.stringify([...jobs.values()], null, 2);
    await fs.writeFile(config.jobStoreFile, data, 'utf8');
  } catch {
    // Persistence is best-effort; never let it break a request.
  }
}

export async function loadJobs() {
  try {
    const raw = await fs.readFile(config.jobStoreFile, 'utf8');
    for (const job of JSON.parse(raw)) jobs.set(job.id, job);
  } catch {
    // No store yet — start empty.
  }
}

export function createJob({ subdomain, fqdn, action }) {
  const now = new Date().toISOString();
  const job = {
    id: crypto.randomUUID(),
    action, // 'provision' | 'remove' | 'teardown'
    subdomain,
    fqdn,
    status: JobStatus.PENDING,
    steps: [],
    error: null,
    createdAt: now,
    updatedAt: now,
  };
  jobs.set(job.id, job);
  persist();
  return job;
}

export function updateJob(id, patch) {
  const job = jobs.get(id);
  if (!job) return null;
  Object.assign(job, patch, { updatedAt: new Date().toISOString() });
  persist();
  return job;
}

export function addStep(id, name, detail) {
  const job = jobs.get(id);
  if (!job) return null;
  job.steps.push({ name, detail: detail || null, at: new Date().toISOString() });
  job.updatedAt = new Date().toISOString();
  persist();
  return job;
}

export function getJob(id) {
  return jobs.get(id) || null;
}

export function listJobs() {
  return [...jobs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

// Is there an active (non-terminal) job for this fqdn?
export function activeJobFor(fqdn) {
  return [...jobs.values()].find(
    (j) =>
      j.fqdn === fqdn &&
      j.status !== JobStatus.COMPLETED &&
      j.status !== JobStatus.FAILED,
  );
}
