#!/usr/bin/env node
// Runs the test against one environment.
//
//   npm test [local|qa|rc|prod] [more playwright options]
//   npm run test:headed [local|qa|rc|prod]
//   npm run report [local|qa|rc|prod]      open that environment's last report
//
// Defaults to local. qa and rc need the VPN (prod sometimes does): the
// environment is checked before the browser starts.
const https = require('https');
const path = require('path');
const { spawn, execFile } = require('child_process');

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a === '--headed' || a === '--report'));
const rest = args.filter((a) => !flags.has(a));
const name = rest[0] && !rest[0].startsWith('-') ? rest.shift() : 'local';

process.env.E2E_ENV = name;
let env;
try {
  env = require('./lib/env'); // validates the name
} catch (err) {
  console.error(err.message);
  process.exit(1);
}

if (flags.has('--report')) {
  const file = path.join(__dirname, 'report', env.ENV, 'index.html');
  execFile('open', [file], (err) => {
    if (err) {
      console.error(`No report for ${env.ENV} yet (${file}). Run: npm test ${env.ENV}`);
      process.exit(1);
    }
  });
  return;
}

/** Any HTTP answer means the host is reachable (certificates aren't checked here). */
function reachable(url) {
  return new Promise((resolve) => {
    const req = https.get(url, { rejectUnauthorized: false, timeout: 10000 }, (res) => {
      res.resume();
      resolve(true);
    });
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.on('error', () => resolve(false));
  });
}

(async () => {
  console.log(`Story contribution test → ${env.ENV} (${env.LAUNCHER_URL})`);
  if (!env.IS_LOCAL) {
    env.email('check'); // fails early if E2E_EMAIL isn't set
    console.log(`Sign-in emails go to ${process.env.E2E_EMAIL}: the test tells you which one to open.`);
    console.log('Stages 10-13 (ordering a book) run only locally.');
  }
  if (!(await reachable(env.LAUNCHER_URL))) {
    const vpn = env.NEEDS_VPN || env.ENV === 'prod' ? ' Is the VPN on?' : ' Are the local services running?';
    console.error(`Can't reach ${env.LAUNCHER_URL}.${vpn}`);
    process.exit(1);
  }
  const cli = path.join(path.dirname(require.resolve('@playwright/test/package.json')), 'cli.js');
  const child = spawn(process.execPath, [cli, 'test', ...rest], {
    stdio: 'inherit',
    env: { ...process.env, E2E_ENV: env.ENV, ...(flags.has('--headed') ? { HEADED: '1' } : {}) },
  });
  child.on('exit', (code) => process.exit(code ?? 1));
})();
