// Records every check with a screenshot, for lib/summary-reporter.js.
//
//   const c = checks(testInfo);
//   await c.stage('1. Owner creates a story book', async () => {
//     await c.check(page, 'Upload: 22 photos added', async () => { ...expect... });
//   });
//
// A failed check is soft: it is recorded, the test is marked failed, and the
// run goes on. Pass { hard: true } when the next steps can't run without it.
const { test, expect } = require('@playwright/test');

const ANSI = /\u001b\[[0-9;]*m/g;
const clean = (msg) => String(msg || '').replace(ANSI, '').split('\n').filter((l) => l.trim()).slice(0, 12).join('\n');
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50);

function checks(testInfo, plan) {
  let n = 0;
  let stageTitle = '';
  const attachJson = (name, data) => testInfo.attach(name, { body: JSON.stringify(data), contentType: 'application/json' });

  if (plan) attachJson('plan', plan);

  return {
    /** Shown in the report header (emails, links, ids). */
    info(key, value) {
      return attachJson('info', { key, value: String(value) });
    },

    async stage(title, fn) {
      stageTitle = title;
      await attachJson('stage', { title });
      return test.step(title, fn);
    },

    /**
     * @param {import('@playwright/test').Page | import('@playwright/test').Locator | null} target  what to screenshot
     * @param {string} name
     * @param {() => Promise<any>} fn  use expect / expect.soft inside
     * @param {{ hard?: boolean, note?: string, fullPage?: boolean }} [opts]
     */
    async check(target, name, fn, opts = {}) {
      n += 1;
      const id = String(n).padStart(2, '0');
      return test.step(name, async () => {
        const before = testInfo.errors.length;
        let thrown = null;
        let result;
        try {
          result = await fn();
        } catch (e) {
          thrown = e;
        }
        const softError = testInfo.errors.length > before ? testInfo.errors[testInfo.errors.length - 1] : null;
        const pass = !thrown && !softError;

        let shot = null;
        if (target) {
          const file = testInfo.outputPath(`${id}-${slug(name)}.png`);
          try {
            await target.screenshot({ path: file, fullPage: !!opts.fullPage, timeout: 15000 });
            shot = file;
          } catch (e) { /* page gone: no screenshot */ }
        }
        await attachJson('check', {
          id,
          stage: stageTitle,
          name,
          pass,
          hard: !!opts.hard,
          note: opts.note || '',
          detail: pass ? (typeof result === 'string' ? result : '') : clean((thrown || softError).message),
          shot,
        });

        if (thrown) {
          if (opts.hard) throw thrown;
          // Soft: mark the test failed but carry on.
          expect.soft(false, `${name}\n${clean(thrown.message)}`).toBeTruthy();
        }
        return result;
      });
    },
  };
}

module.exports = { checks };
