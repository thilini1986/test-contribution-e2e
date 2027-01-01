#!/usr/bin/env node
// Runs one test (job) against one environment.
//
//   npm test [local|qa|rc|prod] [-j=<job>] [more playwright options]
//   npm run test:headed [local|qa|rc|prod] [-j=<job>]
//   npm run report [local|qa|rc|prod] [-j=<job>]   open its last report
//
// Jobs (lib/jobs.js): contribution (default), remove-filtered.
// Defaults to local. qa and rc need the VPN (prod sometimes does): the
// environment is checked before the browser starts.
const https = require('https');
const path = require('path');
const { spawn, execFile } = require('child_process');
const { takeJob } = require('./lib/jobs');

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a === '--headed' || a === '--report'));
const given = args.filter((a) => !flags.has(a));
const name = given[0] && !given[0].startsWith('-') ? given.shift() : 'local';

process.env.E2E_ENV = name;
let env;
let job;
let rest;
try {
  ({ job, rest } = takeJob(given)); // validates the job
  env = require('./lib/env'); // validates the name
} catch (err) {
  console.error(err.message);
  process.exit(1);
}

if (flags.has('--report')) {
  const file = path.join(__dirname, 'report', job.report(env.ENV), 'index.html');
  execFile('open', [file], (err) => {
    if (err) {
      console.error(`No report for ${env.ENV} yet (${file}). Run: npm test ${env.ENV}${job.isDefault ? '' : ` -j=${job.name}`}`);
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
  console.log(`${job.title} test → ${env.ENV} (${env.LAUNCHER_URL})`);
  if (!env.IS_LOCAL) {
    env.email('check'); // fails early if E2E_EMAIL isn't set
    if (job.isDefault) {
      console.log(`Sign-in emails go to ${process.env.E2E_EMAIL}: the test tells you which one to open.`);
      console.log('Stages 10-13 (ordering a book) run only locally.');
    }
  }
  if (!(await reachable(env.LAUNCHER_URL))) {
    const vpn = env.NEEDS_VPN || env.ENV === 'prod' ? ' Is the VPN on?' : ' Are the local services running?';
    console.error(`Can't reach ${env.LAUNCHER_URL}.${vpn}`);
    process.exit(1);
  }
  const cli = path.join(path.dirname(require.resolve('@playwright/test/package.json')), 'cli.js');
  const child = spawn(process.execPath, [cli, 'test', ...rest], {
    stdio: 'inherit',
    env: { ...process.env, E2E_ENV: env.ENV, E2E_JOB: job.name, ...(flags.has('--headed') ? { HEADED: '1' } : {}) },
  });
  child.on('exit', (code) => process.exit(code ?? 1));
})();
