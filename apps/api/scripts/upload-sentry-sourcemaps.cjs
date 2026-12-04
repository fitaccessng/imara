const { spawnSync } = require('node:child_process');

if (!process.env.SENTRY_AUTH_TOKEN) {
  console.info('Skipping API source-map upload: SENTRY_AUTH_TOKEN is not configured.');
  process.exit(0);
}

const args = ['sourcemaps', 'upload', 'dist'];
if (process.env.SENTRY_RELEASE) {
  args.push('--release', process.env.SENTRY_RELEASE);
}

const result = spawnSync('sentry', args, { stdio: 'inherit' });
if (result.error) throw result.error;
if (result.status !== 0) {
  process.exit(result.status ?? 1);
}
