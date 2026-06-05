import { execFile } from 'node:child_process';

// Promisified execFile. Uses an argv array (never a shell string) so subdomain
// values can't be interpreted by a shell. Resolves with { stdout, stderr } and
// rejects with an Error carrying the captured output on a non-zero exit.
export function run(file, args, { timeout } = {}) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout, maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        err.stdout = stdout;
        err.stderr = stderr;
        err.command = `${file} ${args.join(' ')}`;
        reject(err);
        return;
      }
      resolve({ stdout, stderr });
    });
  });
}
