// Load .env into process.env BEFORE any module that reads it. config.js reads
// process.env at import time, so this must be the first import (ESM evaluates
// imports top-down). Missing .env is a no-op — fine for Docker/prod.
import 'dotenv/config';
import express from 'express';
import { config } from './config.js';
import { router } from './routes.js';
import { loadJobs } from './jobs.js';

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '16kb' }));

// Optional bearer-token auth. Skipped entirely when API_KEY is unset, and
// always allows the unauthenticated health check.
app.use((req, res, next) => {
  if (!config.apiKey || req.path === '/health') return next();
  const header = req.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (token !== config.apiKey) {
    return res.status(401).json({ error: 'unauthorized' });
  }
  next();
});

app.use('/', router);

// 404
app.use((req, res) => {
  res.status(404).json({ error: 'not found' });
});

// Centralized error handler.
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'invalid JSON body' });
  }
  console.error('[error]', err);
  res.status(500).json({ error: 'internal error', detail: err.message });
});

async function main() {
  await loadJobs();
  app.listen(config.port, config.host, () => {
    console.log(
      `nginx-subdomain-api listening on http://${config.host}:${config.port} ` +
        `(base domain: ${config.baseDomain}, upstream: ${config.upstream})`,
    );
  });
}

main();
