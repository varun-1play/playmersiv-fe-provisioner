import { promises as fs } from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { confFileName } from './templates.js';
import { run } from './exec.js';

function confPath(fqdn) {
  return path.join(config.nginxConfDir, confFileName(fqdn));
}

export async function configExists(fqdn) {
  try {
    await fs.access(confPath(fqdn));
    return true;
  } catch {
    return false;
  }
}

export async function writeConfig(fqdn, contents) {
  await fs.mkdir(config.nginxConfDir, { recursive: true });
  // Write atomically so nginx never sees a half-written file.
  const target = confPath(fqdn);
  const tmp = `${target}.tmp`;
  await fs.writeFile(tmp, contents, 'utf8');
  await fs.rename(tmp, target);
  return target;
}

export async function removeConfig(fqdn) {
  try {
    await fs.unlink(confPath(fqdn));
    return true;
  } catch (err) {
    if (err.code === 'ENOENT') return false;
    throw err;
  }
}

export async function listConfigs() {
  try {
    const files = await fs.readdir(config.nginxConfDir);
    return files
      .filter((f) => f.endsWith('.conf') && f !== 'default.conf')
      .map((f) => f.replace(/\.conf$/, ''));
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

// Build the argv to run an nginx subcommand, either inside the container
// (docker exec) or directly on the host when nginxContainer is empty.
function nginxArgv(nginxArgs) {
  if (config.nginxContainer) {
    return ['exec', config.nginxContainer, 'nginx', ...nginxArgs];
  }
  return nginxArgs;
}

function nginxBinary() {
  return config.nginxContainer ? 'docker' : 'nginx';
}

// Validate config syntax (`nginx -t`) then reload (`nginx -s reload`).
// Throws if either step fails, with nginx's stderr attached.
export async function testAndReload() {
  await run(nginxBinary(), nginxArgv(['-t']), { timeout: config.reloadTimeoutMs });
  await run(nginxBinary(), nginxArgv(['-s', 'reload']), { timeout: config.reloadTimeoutMs });
}
