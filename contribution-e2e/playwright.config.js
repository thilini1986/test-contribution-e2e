// Story book end-to-end tests, one job per run (lib/jobs.js).
// Run: npm test [local|qa|rc|prod] [-j=<job>]   (run.js; needs Node 20+)
const { defineConfig } = require('@playwright/test');
const env = require('./lib/env');
const { getJob } = require('./lib/jobs');

const job = getJob();
// Each job keeps its own results.
const suffix = job.isDefault ? '' : `-${job.name}`;

module.exports = defineConfig({
  testDir: './tests',
  testMatch: job.spec,
  // Off local, a person opens each sign-in email (up to EMAIL_WAIT_MS each).
  timeout: (env.IS_LOCAL ? 20 : 90) * 60 * 1000,
  expect: { timeout: 30 * 1000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  outputDir: `./test-results${suffix}`,
  reporter: [
    ['list'],
    ['./lib/summary-reporter.js', { outputFolder: `report/${job.report(env.ENV)}`, title: job.title, env: env.ENV, url: env.MOMENTS_URL }],
    ['html', { outputFolder: `playwright-report${suffix}`, open: 'never' }],
  ],
  use: {
    channel: 'chrome', // the installed Google Chrome; no browser download
    headless: process.env.HEADED ? false : true,
    ignoreHTTPSErrors: true, // local mkcert certificates
    viewport: { width: 1400, height: 900 },
    actionTimeout: 30 * 1000,
    navigationTimeout: 60 * 1000,
    screenshot: 'only-on-failure',
    // Off by default: with several browser contexts over a long run, saving
    // the trace at the end sometimes fails (ENOENT on a .network file) and
    // marks a passing run failed. Every check has its own screenshot anyway.
    // TRACE=1 npm test records it.
    trace: process.env.TRACE ? 'retain-on-failure' : 'off',
  },
});
