// Story contribution, end to end, on the local setup:
//   1. The owner makes a story book from photos, with chapter titles, stories and a caption
//   2. The owner gets the contribution link from the invite dialog
//   3. A guest opens the link, adds photos (with a chapter title, story and caption) and sends them
//   4. The owner's bell shows the contribution
//   5. The owner reviews it: photos merge into the right chapters; "Add to book"
//   6. The book has the new photos, in the right chapters, after a reload too
//   7. The owner adds photos from another device (a phone) through the device link
//   8. The owner's bell shows them; the owner reviews their own photos and adds them
//   9. The book has the device photos too, after a reload as well
//  10. The book is ordered (the call checkout-api makes): its contribution link closes
//  11. The links already shared (friend and device) say "This book has been ordered"
//  12. The owner duplicates the ordered book: the copy turns the same link back on
//  13. A new guest contributes through the copy's link: only the copy is notified and
//      updated; the ordered book stays as it was
//  14. Two more guests upload and send at the same moment: two separate batches,
//      each reviewed and added on its own
//  15. A guest arranges their own chapters: photos from two days in one chapter,
//      and photos without a date in a new chapter they dated and named. The
//      guest isn't asked for those dates; the owner gets both chapters as made
//
// Every check is recorded with a screenshot in report/index.html.
const { test, expect, devices } = require('@playwright/test');
const { execFile } = require('child_process');
const fs = require('fs');
const env = require('../lib/env');
const { checks } = require('../lib/checks');
const { undatedCopies } = require('../lib/undated-photos');

const STAGES = [
  '1. Owner creates a story book',
  '2. Owner gets the contribution link',
  '3. Guest contributes photos',
  '4. Owner is notified',
  '5. Owner reviews and accepts',
  '6. The book is updated',
  '7. Owner adds photos from another device',
  '8. Owner reviews their own photos',
  '9. The book is updated again',
  '10. Owner orders the book',
  '11. Shared links stop working',
  '12. Owner duplicates the ordered book',
  '13. Guest contributes to the copy only',
  '14. Two guests share photos at the same time',
  '15. Guest\'s own chapters reach the owner',
];

const { stamp } = env;
// Locally @example.com; on qa/rc/prod E2E_EMAIL addresses (see lib/env.js).
const OWNER_EMAIL = env.email('owner');
const GUEST_EMAIL = env.email('guest');

// ---------- page helpers ----------

/** Chapters of a launcher Organize step (the book launcher, the guest review or the owner's review iframe). */
async function readChapters(root) {
  return root.locator('[data-testid^=organize-section-item-]').evaluateAll((els) => els.map((s) => ({
    title: s.querySelector('input[id^=sectionTitleInput_]')?.value || '',
    date: s.querySelector('input[id^=sectionDateInput_]')?.value || '',
    story: (s.querySelector('.rte-editor')?.innerText || '').trim(),
    photos: s.querySelectorAll('.photo-card').length,
    newPhotos: s.querySelectorAll('.photo-card.is-proposed-photo').length,
    captions: [...s.querySelectorAll('.caption-badge')].map((c) => (c.innerText || c.title || '').trim()),
  })));
}

/** Chapters as laid out in the book update view: a chapter starts at a page with a chapter heading. */
async function readBook(page) {
  return page.evaluate(() => {
    const chapters = [];
    let current = null;
    for (const pg of document.querySelectorAll('[data-update-page-id]')) {
      const heading = pg.querySelector('.photo-grid--chapter__title');
      if (heading) {
        const title = heading.innerText.trim();
        const dateEl = (pg.querySelector('.photo-grid--chapter__date')?.innerText || '').trim();
        current = {
          title,
          // An untitled chapter shows its date as the heading.
          date: dateEl || (/^[A-Za-z]+ \d{1,2}, \d{4}$/.test(title) ? title : ''),
          pageId: pg.getAttribute('data-update-page-id'),
          story: (pg.querySelector('.photo-grid--chapter__body-window')?.innerText || '').trim(),
          photos: 0,
          captions: [],
          pages: 0,
        };
        chapters.push(current);
      }
      if (!current) continue;
      current.pages += 1;
      current.photos += pg.querySelectorAll('.photo-grid--placeholder__image__positioner img').length;
      for (const c of pg.querySelectorAll('.page-captions-container')) {
        const t = c.innerText.trim();
        if (t) current.captions.push(t);
      }
    }
    return { pages: document.querySelectorAll('[data-update-page-id]').length, chapters };
  });
}

/** Scrolls the book to a chapter's first page, so the check's screenshot shows it. */
async function showChapter(page, chapter) {
  if (!chapter?.pageId) return;
  await page.locator(`[data-update-page-id="${chapter.pageId}"]`).scrollIntoViewIfNeeded().catch(() => {});
  await page.waitForTimeout(500);
}

const summary = (chapters) => chapters.map((c) => `${c.title || '(untitled)'} · ${c.date} · ${c.photos} photos${c.newPhotos ? ` (${c.newPhotos} NEW)` : ''}`).join('\n');

async function openPhotoAndCaption(page, chapter, caption) {
  await chapter.locator('.photo-card').first().click({ force: true, position: { x: 60, y: 40 } });
  await page.locator('#photoModalCaptionInput').fill(caption);
  await page.keyboard.press('Escape'); // the close button doesn't always close it
  await expect(page.locator('#photoModal')).toBeHidden();
}

async function fillChapter(page, chapter, { title, story, caption }) {
  await chapter.locator('input[id^=sectionTitleInput_]').fill(title);
  await chapter.locator('.rte-editor').click();
  await page.keyboard.type(story);
  if (caption) await openPhotoAndCaption(page, chapter, caption);
}

/**
 * "Move to another chapter" in the photo popup: to a chapter id, 'new', or
 * { text } for the option showing that text (a new chapter's id changes once
 * it's saved).
 */
async function movePhoto(page, card, target) {
  await card.click({ force: true, position: { x: 60, y: 40 } });
  await page.locator('#photoModalMoveBtn').click();
  const options = page.locator('#photoModalMove .pcm-move-option');
  await (typeof target === 'string'
    ? options.and(page.locator(`[data-target="${target}"]`))
    : options.filter({ hasText: target.text })).click();
  await expect(page.locator('#photoModal')).toBeHidden();
}

const sectionIdOf = async (item) => (await item.getAttribute('data-testid')).replace('organize-section-item-', '');

async function waitNextEnabled(page, timeout = 4 * 60 * 1000) {
  await expect(page.getByTestId('launcher-cta-next-button')).toBeEnabled({ timeout });
}

/** Locally the magic-link email never arrives: unlock the sign-in token as the link would. */
async function unlockMagicLink(email) {
  const run = () => new Promise((resolve) => {
    execFile(process.env.UNLOCK_NODE || 'node', [env.UNLOCK_SCRIPT, email], { timeout: 60000 }, (err, stdout, stderr) => {
      resolve(`${stdout}${stderr}${err ? err.message : ''}`);
    });
  });
  let out = '';
  for (let i = 0; i < 5; i += 1) {
    out = await run();
    if (/Unlocked [1-9]/.test(out)) return out.match(/Unlocked.*$/m)[0];
    await new Promise((r) => setTimeout(r, 3000));
  }
  throw new Error(`Could not unlock the magic link for ${email}:\n${out.slice(-800)}`);
}

const BANNER_ID = 'e2e-open-email-banner';
/** A banner over the page that is waiting: which email to open. */
async function showBanner(page, text) {
  await page.evaluate(([id, msg]) => {
    document.getElementById(id)?.remove();
    const el = document.createElement('div');
    el.id = id;
    el.textContent = msg;
    Object.assign(el.style, {
      position: 'fixed', left: '50%', top: '12px', transform: 'translateX(-50%)', zIndex: 2147483647,
      background: '#111827', color: '#fff', padding: '12px 18px', borderRadius: '10px',
      font: '600 15px/1.4 system-ui, sans-serif', boxShadow: '0 8px 30px rgba(0,0,0,.35)', pointerEvents: 'none',
      maxWidth: '90vw', textAlign: 'center',
    });
    document.body.appendChild(el);
  }, [BANNER_ID, text]).catch(() => {});
}

/**
 * Opens the magic links sent to these addresses, each for the page waiting on
 * "Check your email": [[email, page], ...].
 * Locally the test unlocks them. On qa/rc/prod a person opens the emails (on
 * any device): the test says which, then waits for each page to move on.
 */
async function openMagicLinks(pairs) {
  if (env.CAN_UNLOCK) {
    const out = [];
    for (const [email] of pairs) out.push(await unlockMagicLink(email));
    return out.join('\n');
  }
  const list = pairs.map(([email]) => email).join('\n  ');
  const minutes = Math.round(env.EMAIL_WAIT_MS / 60000);
  process.stdout.write(`\n\x1b[1;45;97m ACTION \x1b[0m Open the PastBook sign-in email${pairs.length > 1 ? 's' : ''} sent to:\n  ${list}\n  (on any device; waiting up to ${minutes} min)\n\n`);
  for (const [email, page] of pairs) await showBanner(page, `📧 Open the PastBook sign-in email sent to ${email} (on any device)`);
  const started = Date.now();
  await Promise.all(pairs.map(([email, page]) => page.getByTestId('contribution-check-email-step')
    .waitFor({ state: 'hidden', timeout: env.EMAIL_WAIT_MS })
    .catch(() => { throw new Error(`The sign-in email to ${email} wasn't opened within ${minutes} min.`); })));
  for (const [, page] of pairs) await page.evaluate((id) => document.getElementById(id)?.remove(), BANNER_ID).catch(() => {});
  return `Opened by hand in ${Math.round((Date.now() - started) / 1000)} s: ${pairs.map(([email]) => email).join(', ')}`;
}
const MAGIC_NOTE = env.CAN_UNLOCK
  ? 'Locally the email never arrives: lib/unlock-magic-link.js unlocks the token as the link does.'
  : `On ${env.ENV} the sign-in email is opened by hand (the test waits for it).`;

/** The invite dialog's QR code drawing: changes when the link changes. */
async function qrPath(page) {
  const path = page.locator('[role=img][aria-label="QR code"] svg path');
  await expect(path).toHaveAttribute('d', /.+/, { timeout: 30000 });
  return path.getAttribute('d');
}

/** Runs lib/order-book.js (order a book, read a link's row) and returns its JSON. */
function orderScript(...args) {
  return new Promise((resolve, reject) => {
    execFile(process.env.UNLOCK_NODE || process.execPath, [env.ORDER_SCRIPT, ...args], { timeout: 60000 }, (err, stdout, stderr) => {
      if (err) reject(new Error(`${stderr || err.message}`.trim()));
      else resolve(JSON.parse(stdout.trim().split('\n').pop()));
    });
  });
}
const linkState = async (contributionId) => (await orderScript('link', contributionId)).allow_contributing;
const contributionIdOf = (url) => new URL(url).pathname.split('/')[3];
const bookIdOf = (url) => new URL(url).pathname.split('/')[2];

async function openBell(page) {
  await page.getByRole('button', { name: 'Notifications' }).click();
  const panel = page.getByRole('dialog', { name: 'Notification center' });
  await expect(panel).toBeVisible();
  return panel;
}

// ---------- the test ----------

test('story contribution: owner → guest → review → book', async ({ browser }, testInfo) => {
  // Ordering (stages 10-13) runs only locally: elsewhere they show as not run.
  const ORDER_STAGES = STAGES.slice(9, 13);
  const plan = STAGES.map((t) => (!env.CAN_ORDER && ORDER_STAGES.includes(t) ? `${t} (local only)` : t));
  const c = checks(testInfo, plan);
  await c.info('Environment', `${env.ENV} · ${env.MOMENTS_URL}`);
  await c.info('Owner', OWNER_EMAIL);
  await c.info('Guest', `${env.GUEST.firstName} ${env.GUEST.lastName} <${GUEST_EMAIL}>`);
  for (const f of [...env.OWNER_PHOTOS, ...env.GUEST_PHOTOS, ...env.DEVICE_PHOTOS, ...env.COPY_GUEST_PHOTOS, ...env.PARALLEL_GUESTS.flatMap((g) => g.photos),
    ...env.CHAPTER_GUEST.dayOne, ...env.CHAPTER_GUEST.dayTwo, ...env.CHAPTER_GUEST.undatedFrom]) {
    if (!fs.existsSync(f)) throw new Error(`Missing test photo ${f}`);
  }

  // Separate browsers: the owner and the guest must not share cookies.
  const ownerCtx = await browser.newContext();
  const guestCtx = await browser.newContext();
  const owner = await ownerCtx.newPage();
  const guest = await guestCtx.newPage();

  let bookUrl = '';
  let link = '';
  let friendQr = '';
  let bookBefore = null;

  // ------------------------------------------------------------------
  await c.stage(STAGES[0], async () => {
    await c.check(owner, 'Upload: the owner adds 22 photos', async () => {
      await owner.goto(env.LAUNCHER_URL);
      await owner.getByTestId('upload-step-file-input').waitFor({ state: 'attached' });
      await owner.getByTestId('upload-step-file-input').setInputFiles(env.OWNER_PHOTOS);
      await owner.getByTestId('upload-step-tutorial-skip').click({ timeout: 5000 }).catch(() => {});
      await expect(owner.getByText(`${env.OWNER_PHOTOS.length} photos`, { exact: true })).toBeVisible();
      await waitNextEnabled(owner);
      await expect(owner.getByTestId('launcher-cta-next-button')).toHaveText(/organize photos/i);
    }, { hard: true });

    await c.check(owner, 'Organize: photos are proposed as one chapter per day (Sep 20: 2, Sep 22: 20)', async () => {
      await owner.getByTestId('launcher-cta-next-button').click();
      await expect(owner.getByTestId('organize-header-title')).toHaveText('Organize your story');
      await owner.getByTestId('onboard-skip').click({ timeout: 10000 }).catch(() => {});
      const chapters = await readChapters(owner);
      expect(chapters.map((ch) => [ch.date, ch.photos]), summary(chapters)).toEqual(
        env.OWNER_CHAPTERS.map((ch) => [ch.date, ch.photos]),
      );
      return summary(chapters);
    }, { hard: true });

    await c.check(owner, 'Organize: chapter titles, stories and a photo caption are added', async () => {
      const items = owner.locator('[data-testid^=organize-section-item-]');
      for (let i = 0; i < env.OWNER_CHAPTERS.length; i += 1) {
        await fillChapter(owner, items.nth(i), env.OWNER_CHAPTERS[i]);
      }
      await owner.waitForTimeout(env.AUTOSAVE_WAIT_MS);
      const chapters = await readChapters(owner);
      env.OWNER_CHAPTERS.forEach((want, i) => {
        expect.soft(chapters[i].title, `chapter ${i + 1} title`).toBe(want.title);
        expect.soft(chapters[i].story, `chapter ${i + 1} story`).toBe(want.story);
      });
      // Reopen the photo: the caption was kept
      await items.first().locator('.photo-card').first().click({ force: true, position: { x: 60, y: 40 } });
      await expect.soft(owner.locator('#photoModalCaptionInput')).toHaveValue(env.OWNER_CHAPTERS[0].caption);
      await owner.keyboard.press('Escape');
      return summary(chapters);
    });

    await c.check(owner, 'Cover: title and a cover photo', async () => {
      await owner.getByTestId('launcher-cta-next-button').click();
      await owner.locator('#coverTitleInput').fill(env.BOOK_TITLE);
      await owner.getByTestId('launcher-cta-next-button').click(); // Next: cover design
      await owner.getByText('One of my photos', { exact: true }).click();
      await owner.locator('[data-testid^=book-cover-picker-item-]').nth(3).click();
      await expect(owner.locator('.book-cover-picker-modal')).toBeHidden();
      for (const label of [/cover title/i, /cover color/i, /^Done$/]) {
        await expect(owner.getByTestId('launcher-cta-next-button')).toHaveText(label);
        await owner.getByTestId('launcher-cta-next-button').click();
      }
      await expect(owner.getByText("You're ready to create your book!")).toBeVisible();
    }, { hard: true });

    await c.check(owner, 'Create account and create the book', async () => {
      await waitNextEnabled(owner);
      await owner.getByTestId('launcher-cta-next-button').click(); // Create book preview
      await owner.getByTestId('auth-tab-signup').click();
      await owner.getByTestId('auth-signup-email-input').fill(OWNER_EMAIL);
      await owner.getByTestId('launcher-cta-next-button').click();
      await owner.waitForURL(/\/books\/[^/]+\/update/, { timeout: 3 * 60 * 1000 });
      await expect(owner.locator('[data-update-page-id]').first()).toBeVisible({ timeout: 60000 });
      bookUrl = owner.url().split('?')[0];
      await c.info('Book', bookUrl);
      return bookUrl;
    }, { hard: true });

    await c.check(owner, 'Book: chapter titles, stories and the caption are on the pages', async () => {
      // Pages render in stages: wait until both chapters are laid out.
      await expect.poll(async () => (await readBook(owner)).chapters.length, { timeout: 30000 }).toBe(env.OWNER_CHAPTERS.length);
      await owner.waitForTimeout(3000);
      bookBefore = await readBook(owner);
      const got = bookBefore.chapters;
      expect(got.map((ch) => ch.title)).toEqual(env.OWNER_CHAPTERS.map((ch) => ch.title));
      env.OWNER_CHAPTERS.forEach((want, i) => {
        expect.soft(got[i]?.story, `"${want.title}" story`).toBe(want.story);
      });
      // Captions can render a moment after the photos: give them 30 s.
      await expect.poll(async () => ((await readBook(owner)).chapters[0]?.captions || []).join(' | '), {
        message: 'caption on the first chapter', timeout: 30000,
      }).toContain(env.OWNER_CHAPTERS[0].caption).catch((e) => expect.soft(false, e.message).toBeTruthy());
      return `${bookBefore.pages} pages\n${summary(got)}`;
    });

    await c.check(owner, 'Book: each chapter has its photos (2 and 20)', async () => {
      await showChapter(owner, bookBefore.chapters[1]);
      const got = bookBefore.chapters.map((ch) => ch.photos);
      expect(got).toEqual(env.OWNER_CHAPTERS.map((ch) => ch.photos));
    });

    await c.check(owner, 'Book: chapter dates match the photos (Sep 20, Sep 22)', async () => {
      await showChapter(owner, bookBefore.chapters[0]);
      const got = bookBefore.chapters.map((ch) => ch.date.toUpperCase());
      expect(got).toEqual(env.OWNER_CHAPTERS.map((ch) => ch.label));
    }, { note: 'The launcher showed SEP 20 and SEP 22 for these chapters.' });
  });

  // ------------------------------------------------------------------
  await c.stage(STAGES[1], async () => {
    await c.check(owner, 'Update view: invite button opens "Invite collaborator" with two options', async () => {
      await owner.getByRole('button', { name: 'Invite collaborator' }).click();
      await expect(owner.getByText('Invite collaborator', { exact: true }).last()).toBeVisible();
      await expect(owner.getByText('Add photos from another device')).toBeVisible();
      await expect(owner.getByText('Invite a friend to share photos')).toBeVisible();
    }, { hard: true });

    await c.check(owner, '"Invite a friend" shows the upload link, and Copy copies it', async () => {
      await owner.getByText('Invite a friend to share photos').click();
      const input = owner.locator('#inviteShareLink');
      await expect(input).toHaveValue(env.UPLOAD_LINK_RE, { timeout: 30000 });
      link = await input.inputValue();
      await c.info('Contribution link', link);
      friendQr = await qrPath(owner); // to compare with the device link's QR in stage 7
      await ownerCtx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(owner.url()).origin });
      // The dialog sits outside the accessibility tree: find the button next to the link.
      const copy = input.locator('xpath=following-sibling::button');
      await copy.click();
      await expect.soft(copy).toHaveText(/Copied/);
      const clip = await owner.evaluate(() => navigator.clipboard.readText()).catch(() => '');
      expect.soft(clip, 'clipboard').toBe(link);
      return link;
    }, { hard: true });

    await owner.keyboard.press('Escape');
  });

  // ------------------------------------------------------------------
  await c.stage(STAGES[2], async () => {
    await c.check(guest, 'Landing: invite with the book title, cover and "Share photos"', async () => {
      const res = await guest.goto(link);
      expect(res.status(), 'the launcher served the upload page (a 404 here: the dev server lost the route; touch src/pages/new/upload/[contributionId]/[checksum].js)').toBe(200);
      await expect(guest.getByTestId('contribution-invite')).toBeVisible();
      await expect.soft(guest.getByTestId('contribution-body')).toContainText(env.BOOK_TITLE);
      await expect.soft(guest.getByTestId('contribution-cover-image')).toBeVisible();
      await expect(guest.getByTestId('contribution-share-photos')).toBeVisible();
      return await guest.getByTestId('contribution-heading').innerText();
    }, { hard: true });

    await c.check(guest, 'Photos: the guest adds 6 photos', async () => {
      await guest.getByTestId('contribution-share-photos').click();
      await guest.getByTestId('upload-step-file-input').waitFor({ state: 'attached' });
      await guest.getByTestId('upload-step-file-input').setInputFiles(env.GUEST_PHOTOS);
      await waitNextEnabled(guest);
      await expect(guest.getByTestId('launcher-cta-next-button')).toHaveText('Review chapters');
    }, { hard: true });

    await c.check(guest, 'Review: photos sorted into chapters by day (Sep 22: 3, Sep 25: 3)', async () => {
      await guest.getByTestId('launcher-cta-next-button').click();
      await expect(guest.getByTestId('contribution-review-step')).toBeVisible();
      await expect(guest.getByText('We sorted your photos into chapters')).toBeVisible();
      const chapters = await readChapters(guest);
      expect(chapters.map((ch) => [ch.date, ch.photos])).toEqual([['2026-09-22', 3], ['2026-09-25', 3]]);
      return summary(chapters);
    }, { hard: true });

    await c.check(guest, 'Review: the guest names the Sep 25 chapter, adds a story and a caption', async () => {
      const items = guest.locator('[data-testid^=organize-section-item-]');
      await fillChapter(guest, items.nth(1), env.GUEST.chapter);
      await guest.waitForTimeout(env.AUTOSAVE_WAIT_MS);
      const chapters = await readChapters(guest);
      expect(chapters[1].title).toBe(env.GUEST.chapter.title);
      expect(chapters[1].story).toBe(env.GUEST.chapter.story);
      return summary(chapters);
    });

    await c.check(guest, 'Send step: summary "6 photos · 2 chapters"; empty fields show errors', async () => {
      await guest.getByTestId('launcher-cta-next-button').click(); // Looks good, continue
      await expect(guest.getByTestId('contribution-details-step')).toBeVisible();
      await expect.soft(guest.getByTestId('contribution-details-summary')).toContainText('6 photos · 2 chapters');
      await guest.getByTestId('launcher-cta-next-button').click();
      await expect.soft(guest.locator('#details_firstName_error')).toHaveText('Please add your first name');
      await expect.soft(guest.locator('#details_lastName_error')).toHaveText('Please add your last name');
      await expect.soft(guest.locator('#details_email_error')).toHaveText('Please add your email');
    });

    await c.check(guest, 'Send: name and email, then "Check your email"', async () => {
      await guest.locator('#details_firstName').fill(env.GUEST.firstName);
      await guest.locator('#details_lastName').fill(env.GUEST.lastName);
      await guest.locator('#details_email').fill(GUEST_EMAIL);
      await guest.getByTestId('launcher-cta-next-button').click();
      await expect(guest.locator('#checkEmailTitle')).toHaveText('Check your email');
      await expect.soft(guest.getByTestId('contribution-check-email-step')).toContainText(GUEST_EMAIL);
    }, { hard: true });

    await c.check(guest, 'Magic link opened: the photos are sent and "Thanks, Carlos!" shows', async () => {
      const unlocked = await openMagicLinks([[GUEST_EMAIL, guest]]);
      await expect(guest.getByTestId('contribution-done-step')).toBeVisible({ timeout: 3 * 60 * 1000 });
      await expect.soft(guest.locator('#doneTitle')).toHaveText(`Thanks, ${env.GUEST.firstName}!`);
      await expect.soft(guest.getByTestId('contribution-done-step')).toContainText('Your 6 photos have been sent');
      return unlocked;
    }, { hard: true, note: MAGIC_NOTE });
  });

  // ------------------------------------------------------------------
  let batchItem;
  await c.stage(STAGES[3], async () => {
    await c.check(owner, 'Bell: red dot after the contribution', async () => {
      // The update view polls every 60 s; reload instead of waiting.
      for (let i = 0; i < 12; i += 1) {
        await owner.goto(bookUrl);
        await owner.getByRole('button', { name: 'Notifications' }).waitFor();
        if (await owner.getByTestId('notification-dot').isVisible().catch(() => false)) break;
        await owner.waitForTimeout(5000);
      }
      await expect(owner.getByTestId('notification-dot')).toBeVisible({ timeout: 5000 });
    });

    await c.check(owner, 'Bell: one item "6 new photos to review"', async () => {
      await openBell(owner);
      batchItem = owner.locator('button[data-contribution-batch]');
      await expect(batchItem).toHaveCount(1);
      await expect(batchItem).toContainText('6 new photos to review');
      return (await batchItem.innerText()).replace(/\s+/g, ' ');
    }, { hard: true });

    await c.check(owner, 'Bell: the item names the guest ("Carlos Ruiz shared some photos")', async () => {
      await expect(batchItem).toContainText(`${env.GUEST.firstName} ${env.GUEST.lastName} shared some photos`, { timeout: 5000 });
    }, { note: 'The name the guest typed on the Send step: the launcher saves it on the new account after the email sign-in, and the batch takes it when sent.' });
  });

  // ------------------------------------------------------------------
  const frame = owner.frameLocator('iframe[title="Story chapters and photos"]');
  let review = [];
  await c.stage(STAGES[4], async () => {
    await c.check(owner, 'Review opens from the bell item', async () => {
      await batchItem.click();
      await expect(frame.getByTestId('organize-header-title')).toBeVisible({ timeout: 90000 });
      await expect(frame.locator('button.embedded-proposal-done')).toBeEnabled({ timeout: 90000 });
      return await frame.getByTestId('organize-header-title').innerText();
    }, { hard: true });

    await c.check(owner, 'Review: header names the guest ("Carlos Ruiz shared photos")', async () => {
      await expect(frame.getByTestId('organize-header-title')).toHaveText(`${env.GUEST.firstName} ${env.GUEST.lastName} shared photos`, { timeout: 5000 });
    }, { note: 'The name the guest typed on the Send step: the launcher saves it on the new account after the email sign-in, and the batch takes it when sent.' });

    await c.check(owner, 'Review: merge proposal finds 1 merged chapter', async () => {
      await expect(frame.locator('section[aria-label="Merge proposal"]')).toContainText('1 merged chapter found');
    });

    await c.check(owner, 'Review: the 3 Sep 22 photos merge into "Park Güell morning" (23 photos, 3 NEW)', async () => {
      review = await readChapters(frame);
      const park = review.find((ch) => ch.title === env.OWNER_CHAPTERS[1].title);
      expect(park, summary(review)).toBeTruthy();
      expect([park.photos, park.newPhotos]).toEqual([env.OWNER_CHAPTERS[1].photos + env.GUEST.mergedPhotos, env.GUEST.mergedPhotos]);
      return summary(review);
    });

    await c.check(owner, 'Review: the owner\'s other chapter is unchanged (2 photos, no NEW)', async () => {
      const first = review[0];
      expect([first.title, first.story, first.photos, first.newPhotos]).toEqual([
        env.OWNER_CHAPTERS[0].title, env.OWNER_CHAPTERS[0].story, env.OWNER_CHAPTERS[0].photos, 0,
      ]);
    });

    await c.check(owner, 'Review: the Sep 25 photos are a new chapter (3 NEW) with the guest\'s caption', async () => {
      const sep25 = review.find((ch) => ch.date === env.GUEST.chapter.date);
      expect(sep25, summary(review)).toBeTruthy();
      expect([sep25.photos, sep25.newPhotos]).toEqual([3, 3]);
      expect.soft(sep25.captions).toContain(env.GUEST.chapter.caption);
    });

    await c.check(owner, 'Review: the new chapter keeps the guest\'s title and story', async () => {
      const sep25 = review.find((ch) => ch.date === env.GUEST.chapter.date) || {};
      expect.soft(sep25.title, 'title').toBe(env.GUEST.chapter.title);
      expect.soft(sep25.story, 'story').toBe(env.GUEST.chapter.story);
    }, { note: 'The guest typed these in step 3 (test plan 12.4: "The titles reach the owner\'s review").' });

    await c.check(owner, '"Add to book": the review closes and the book updates', async () => {
      await frame.locator('button.embedded-proposal-done').click();
      await expect(owner.locator('section[role=dialog][aria-label="Edit story"]')).toHaveCount(0, { timeout: 3 * 60 * 1000 });
      // The pages re-render in stages: wait for the new chapter to be laid out.
      await expect.poll(async () => (await readBook(owner)).chapters.length, { timeout: 90000 }).toBe(3);
      await owner.waitForTimeout(3000);
    }, { hard: true });

    await c.check(owner, 'Bell: the item is gone after accepting', async () => {
      await openBell(owner);
      await expect(owner.locator('button[data-contribution-batch]')).toHaveCount(0);
      await owner.keyboard.press('Escape');
    });
  });

  // ------------------------------------------------------------------
  const bookChecks = async (label, book) => {
    const chapters = book.chapters;
    const park = chapters.find((ch) => ch.title === env.OWNER_CHAPTERS[1].title);
    const first = chapters.find((ch) => ch.title === env.OWNER_CHAPTERS[0].title);

    await c.check(owner, `${label}: chapters in order, with the new Sep 25 chapter last`, async () => {
      await showChapter(owner, chapters[2]);
      expect(chapters.length, summary(chapters)).toBe(3);
      expect(chapters.slice(0, 2).map((ch) => ch.title)).toEqual(env.OWNER_CHAPTERS.map((ch) => ch.title));
      expect(chapters[2].date.toUpperCase()).toBe(env.GUEST.chapter.label);
      return `${book.pages} pages\n${summary(chapters)}`;
    });

    await c.check(owner, `${label}: "Park Güell morning" has 23 photos (20 + 3 merged)`, async () => {
      await showChapter(owner, park);
      expect(park?.photos).toBe(env.OWNER_CHAPTERS[1].photos + env.GUEST.mergedPhotos);
    });

    await c.check(owner, `${label}: "Arrival in Barcelona" still has 2 photos, its story and caption`, async () => {
      await showChapter(owner, first);
      expect(first?.photos).toBe(2);
      expect.soft(first?.story).toBe(env.OWNER_CHAPTERS[0].story);
      expect.soft((first?.captions || []).join(' | ')).toContain(env.OWNER_CHAPTERS[0].caption);
    });

    await c.check(owner, `${label}: the Sep 25 chapter has 3 photos and the guest's caption`, async () => {
      await showChapter(owner, chapters[2]);
      expect(chapters[2]?.photos).toBe(3);
      expect.soft((chapters[2]?.captions || []).join(' | ')).toContain(env.GUEST.chapter.caption);
    });

    await c.check(owner, `${label}: the Sep 25 chapter has the guest's title and story`, async () => {
      await showChapter(owner, chapters[2]);
      expect.soft(chapters[2]?.title, 'title').toBe(env.GUEST.chapter.title);
      expect.soft(chapters[2]?.story, 'story').toBe(env.GUEST.chapter.story);
    });

    await c.check(owner, `${label}: chapter dates match the photos`, async () => {
      await showChapter(owner, first);
      expect(chapters.map((ch) => ch.date.toUpperCase())).toEqual([
        env.OWNER_CHAPTERS[0].label, env.OWNER_CHAPTERS[1].label, env.GUEST.chapter.label,
      ]);
    });
  };

  await c.stage(STAGES[5], async () => {
    const after = await readBook(owner);
    await c.check(owner, `Book has more pages (${bookBefore.pages} before)`, async () => {
      expect(after.pages).toBeGreaterThan(bookBefore.pages);
      return `${bookBefore.pages} → ${after.pages} pages`;
    });
    await bookChecks('Book', after);

    await owner.goto(bookUrl);
    await expect(owner.locator('[data-update-page-id]').first()).toBeVisible({ timeout: 60000 });
    await owner.waitForTimeout(3000);
    await bookChecks('After reload', await readBook(owner));
  });

  // ------------------------------------------------------------------
  // The owner's other device: a phone-sized browser with no session of its own.
  const { defaultBrowserType, ...iPhone } = devices['iPhone 13'];
  const phoneCtx = await browser.newContext(iPhone);
  const phone = await phoneCtx.newPage();
  let deviceLink = '';

  await c.stage(STAGES[6], async () => {
    await c.check(owner, 'Invite: "Add photos from another device" shows the device link and a new QR code', async () => {
      await owner.goto(bookUrl);
      await owner.getByRole('button', { name: 'Invite collaborator' }).click();
      await owner.locator('[data-invite-option=device]').click();
      const step = owner.getByTestId('invite-share-step');
      await expect(step).toContainText('Add from another device');
      const input = owner.locator('#inviteShareLink');
      await expect(input).toHaveValue(/device=1/, { timeout: 30000 });
      deviceLink = await input.inputValue();
      await c.info('Device link', deviceLink);
      // The same contribution link, with the device hint and the owner's email in the fragment.
      const url = new URL(deviceLink);
      expect(`${url.origin}${url.pathname}`, 'the friend link without query/fragment').toBe(link);
      expect(url.searchParams.get('device')).toBe('1');
      expect(new URLSearchParams(url.hash.slice(1)).get('email')).toBe(OWNER_EMAIL);
      expect.soft(await qrPath(owner), 'the QR code differs from the friend link\'s').not.toBe(friendQr);
      await owner.keyboard.press('Escape');
      return deviceLink;
    }, { hard: true });

    await c.check(phone, 'Phone landing: "Your book", "Add photos to your book" and "Add photos"', async () => {
      const res = await phone.goto(deviceLink);
      expect(res.status()).toBe(200);
      await expect(phone.getByTestId('contribution-invite')).toBeVisible();
      await expect.soft(phone.getByTestId('contribution-eyebrow')).toHaveText(/^your book$/i);
      await expect.soft(phone.getByTestId('contribution-heading')).toHaveText('Add photos to your book');
      await expect.soft(phone.getByTestId('contribution-body')).toContainText(env.BOOK_TITLE);
      await expect(phone.getByTestId('contribution-share-photos')).toHaveText('Add photos');
    }, { hard: true });

    await c.check(phone, 'Phone photos: the owner adds 5 photos; header "Adding to E2E Spain Trip"', async () => {
      await phone.getByTestId('contribution-share-photos').click();
      await phone.getByTestId('upload-step-file-input').waitFor({ state: 'attached' });
      await expect.soft(phone.getByTestId('contribution-step-for')).toHaveText(`Adding to ${env.BOOK_TITLE}`);
      await phone.getByTestId('upload-step-file-input').setInputFiles(env.DEVICE_PHOTOS);
      await waitNextEnabled(phone);
      await expect(phone.getByTestId('launcher-cta-next-button')).toHaveText('Review chapters');
    }, { hard: true });

    await c.check(phone, 'Phone review: chapters by day (Sep 20: 2, Sep 26: 3) with the owner\'s wording', async () => {
      await phone.getByTestId('launcher-cta-next-button').click();
      await expect(phone.getByTestId('contribution-review-step')).toBeVisible();
      await expect.soft(phone.getByTestId('contribution-review-step')).toContainText('Add a title or a story if you like.');
      await expect.soft(phone.getByTestId('contribution-review-step')).not.toContainText('will see');
      const chapters = await readChapters(phone);
      expect(chapters.map((ch) => [ch.date, ch.photos])).toEqual([
        [env.OWNER_CHAPTERS[0].date, env.DEVICE.mergedPhotos],
        [env.DEVICE.chapter.date, env.DEVICE.chapter.photos],
      ]);
      return summary(chapters);
    }, { hard: true });

    await c.check(phone, 'Phone send step: "Sign in to add these to your book", owner\'s email filled in, no name fields', async () => {
      await phone.getByTestId('launcher-cta-next-button').click(); // Looks good, continue
      const step = phone.getByTestId('contribution-details-step');
      await expect(step).toBeVisible();
      await expect.soft(step).toContainText('Sign in to add these to your book');
      await expect.soft(phone.getByTestId('contribution-details-summary')).toContainText('5 photos · 2 chapters');
      await expect.soft(phone.locator('#details_email')).toHaveValue(OWNER_EMAIL);
      await expect.soft(phone.locator('#details_firstName')).toHaveCount(0);
      await expect.soft(phone.locator('#details_lastName')).toHaveCount(0);
      await expect(phone.getByTestId('launcher-cta-next-button')).toHaveText('Add to my book');
    }, { hard: true });

    await c.check(phone, '"Add to my book": "Check your email" with the owner\'s email', async () => {
      await phone.getByTestId('launcher-cta-next-button').click();
      await expect(phone.locator('#checkEmailTitle')).toHaveText('Check your email');
      await expect.soft(phone.getByTestId('contribution-check-email-step')).toContainText(OWNER_EMAIL);
    }, { hard: true });

    await c.check(phone, 'Magic link opened: "Adding your photos to your book", then "All done!"', async () => {
      const unlocked = await openMagicLinks([[OWNER_EMAIL, phone]]);
      // The sending step can pass in a second: note its title if it shows.
      let sending = '';
      const done = phone.getByTestId('contribution-done-step');
      const deadline = Date.now() + 3 * 60 * 1000;
      while (Date.now() < deadline && !(await done.isVisible().catch(() => false))) {
        const s = phone.getByTestId('contribution-sending-step');
        if (!sending && await s.isVisible().catch(() => false)) sending = (await s.innerText().catch(() => '')).replace(/\s+/g, ' ');
        await phone.waitForTimeout(500);
      }
      await expect(done).toBeVisible({ timeout: 5000 });
      if (sending) expect.soft(sending, 'sending step').toContain('Adding your photos to your book');
      await expect.soft(phone.locator('#doneTitle')).toHaveText('All done!');
      await expect.soft(done).toContainText('Your 5 photos are waiting in your book editor');
      await expect.soft(done).toContainText('Add more photos');
      await expect.soft(phone.getByText('Create my book')).toHaveCount(0);
      return `${unlocked}${sending ? `\nSending step: ${sending}` : '\nSending step passed too fast to see'}`;
    }, { hard: true, note: `The owner's email gets the magic link. ${MAGIC_NOTE}` });
  });

  // ------------------------------------------------------------------
  let selfItem;
  review = [];
  await c.stage(STAGES[7], async () => {
    await c.check(owner, 'Bell: red dot after the device upload', async () => {
      for (let i = 0; i < 12; i += 1) {
        await owner.goto(bookUrl);
        await owner.getByRole('button', { name: 'Notifications' }).waitFor();
        if (await owner.getByTestId('notification-dot').waitFor({ timeout: 10000 }).then(() => true, () => false)) break;
        await owner.waitForTimeout(5000);
      }
      await expect(owner.getByTestId('notification-dot')).toBeVisible({ timeout: 5000 });
    });

    await c.check(owner, 'Bell: "Your photos from another device are ready", "5 photos to add.", phone icon', async () => {
      await openBell(owner);
      selfItem = owner.locator('button[data-contribution-batch]');
      await expect(selfItem).toHaveCount(1);
      await expect(selfItem).toContainText('Your photos from another device are ready');
      await expect.soft(selfItem).toContainText('5 photos to add.');
      // A phone icon in place of the contributor's initials
      await expect.soft(selfItem.locator('svg').first()).toBeVisible();
      return (await selfItem.innerText()).replace(/\s+/g, ' ');
    }, { hard: true });

    await c.check(owner, 'Review: "Photos from your other device", "Your photos" and "Discard photos"', async () => {
      await selfItem.click();
      await expect(frame.getByTestId('organize-header-title')).toBeVisible({ timeout: 90000 });
      await expect(frame.locator('button.embedded-proposal-done')).toBeEnabled({ timeout: 90000 });
      await expect(frame.getByTestId('organize-header-title')).toHaveText('Photos from your other device');
      await expect.soft(frame.getByText('Your photos', { exact: true })).toBeVisible();
      await expect.soft(frame.getByRole('button', { name: 'Discard photos' })).toBeVisible();
      await expect.soft(frame.getByRole('button', { name: 'Decline photos' })).toHaveCount(0);
    }, { hard: true });

    await c.check(owner, 'Review: merge proposal finds 1 merged chapter', async () => {
      await expect(frame.locator('section[aria-label="Merge proposal"]')).toContainText('1 merged chapter found');
    });

    await c.check(owner, 'Review: the 2 Sep 20 photos merge into "Arrival in Barcelona" (4 photos, 2 NEW)', async () => {
      review = await readChapters(frame);
      const first = review.find((ch) => ch.title === env.OWNER_CHAPTERS[0].title);
      expect(first, summary(review)).toBeTruthy();
      expect([first.photos, first.newPhotos]).toEqual([
        env.OWNER_CHAPTERS[0].photos + env.DEVICE.mergedPhotos, env.DEVICE.mergedPhotos,
      ]);
      expect.soft(first.story).toBe(env.OWNER_CHAPTERS[0].story);
      return summary(review);
    });

    await c.check(owner, 'Review: the Sep 26 photos are a new chapter (3 NEW); other chapters unchanged', async () => {
      const sep26 = review.find((ch) => ch.date === env.DEVICE.chapter.date);
      expect(sep26, summary(review)).toBeTruthy();
      expect([sep26.photos, sep26.newPhotos]).toEqual([env.DEVICE.chapter.photos, env.DEVICE.chapter.photos]);
      const park = review.find((ch) => ch.title === env.OWNER_CHAPTERS[1].title);
      const beach = review.find((ch) => ch.date === env.GUEST.chapter.date);
      expect.soft([park?.photos, park?.newPhotos], 'Park Güell morning').toEqual([env.OWNER_CHAPTERS[1].photos + env.GUEST.mergedPhotos, 0]);
      expect.soft([beach?.photos, beach?.newPhotos], 'Sep 25').toEqual([env.GUEST.chapter.photos, 0]);
    });

    await c.check(owner, 'Review: the owner\'s own photos have no "From" badge', async () => {
      const first = frame.locator('[data-testid^=organize-section-item-]').first();
      await first.scrollIntoViewIfNeeded();
      await expect(frame.locator('.photo-card.is-proposed-photo').first()).toBeVisible();
      await expect(frame.locator('.photo-card.is-proposed-photo .photo-owner-badge')).toHaveCount(0);
    }, { note: 'Carlos\'s photos from stage 5 still show "From Carlos Ruiz"; only the new (own) photos are checked.' });

    await c.check(owner, '"Add to book": the review closes and the book updates', async () => {
      await frame.locator('button.embedded-proposal-done').click();
      await expect(owner.locator('section[role=dialog][aria-label="Edit story"]')).toHaveCount(0, { timeout: 3 * 60 * 1000 });
      await expect.poll(async () => (await readBook(owner)).chapters.length, { timeout: 90000 }).toBe(4);
      await owner.waitForTimeout(3000);
    }, { hard: true });

    await c.check(owner, 'Bell: the item is gone after adding', async () => {
      await openBell(owner);
      await expect(owner.locator('button[data-contribution-batch]')).toHaveCount(0);
      await owner.keyboard.press('Escape');
    });
  });

  // ------------------------------------------------------------------
  const deviceBookChecks = async (label, book) => {
    const chapters = book.chapters;
    const first = chapters.find((ch) => ch.title === env.OWNER_CHAPTERS[0].title);
    const park = chapters.find((ch) => ch.title === env.OWNER_CHAPTERS[1].title);
    const beach = chapters.find((ch) => ch.title === env.GUEST.chapter.title);
    const sep26 = chapters[3];

    await c.check(owner, `${label}: 4 chapters in order, with the new Sep 26 chapter last`, async () => {
      await showChapter(owner, sep26);
      expect(chapters.length, summary(chapters)).toBe(4);
      expect(chapters.map((ch) => ch.date.toUpperCase())).toEqual([
        env.OWNER_CHAPTERS[0].label, env.OWNER_CHAPTERS[1].label, env.GUEST.chapter.label, env.DEVICE.chapter.label,
      ]);
      return `${book.pages} pages\n${summary(chapters)}`;
    });

    await c.check(owner, `${label}: "Arrival in Barcelona" has 4 photos (2 + 2 from the phone), its story and caption`, async () => {
      await showChapter(owner, first);
      expect(first?.photos).toBe(env.OWNER_CHAPTERS[0].photos + env.DEVICE.mergedPhotos);
      expect.soft(first?.story).toBe(env.OWNER_CHAPTERS[0].story);
      expect.soft((first?.captions || []).join(' | ')).toContain(env.OWNER_CHAPTERS[0].caption);
    });

    await c.check(owner, `${label}: the Sep 26 chapter has the 3 phone photos`, async () => {
      await showChapter(owner, sep26);
      expect(sep26?.photos).toBe(env.DEVICE.chapter.photos);
    });

    await c.check(owner, `${label}: earlier chapters unchanged (Park Güell 23, Sitges 3 with title and story)`, async () => {
      await showChapter(owner, park);
      expect(park?.photos).toBe(env.OWNER_CHAPTERS[1].photos + env.GUEST.mergedPhotos);
      expect(beach?.photos).toBe(env.GUEST.chapter.photos);
      expect.soft(beach?.story).toBe(env.GUEST.chapter.story);
    });
  };

  await c.stage(STAGES[8], async () => {
    const before = await readBook(owner);
    await deviceBookChecks('Book', before);

    await owner.goto(bookUrl);
    await expect(owner.locator('[data-update-page-id]').first()).toBeVisible({ timeout: 60000 });
    await expect.poll(async () => (await readBook(owner)).chapters.length, { timeout: 30000 }).toBe(4).catch(() => {});
    await owner.waitForTimeout(3000);
    await deviceBookChecks('After reload', await readBook(owner));
  });

  // ------------------------------------------------------------------
  const contributionId = contributionIdOf(link);
  const ordered = (b) => b.chapters.map((ch) => `${ch.title || ch.date}:${ch.photos}`);
  let orderedBook = null; // the book as ordered, to compare with later
  if (env.CAN_ORDER) await c.stage(STAGES[9], async () => {
    await c.check(owner, 'Before ordering: the link is open', async () => {
      // An editable book's update view loads the link once and asks to reopen
      // it: let that call finish, so it can't land after the order closes the link.
      const reopened = owner.waitForResponse((r) => /\/api\/story-contribution\b.*action=reopen/.test(r.url()), { timeout: 90000 });
      await owner.goto(bookUrl);
      await reopened;
      await expect(owner.locator('[data-update-page-id]').first()).toBeVisible({ timeout: 60000 });
      await expect.poll(async () => (await readBook(owner)).chapters.length, { timeout: 30000 }).toBe(4);
      orderedBook = await readBook(owner);
      expect(await linkState(contributionId), 'contributions.allow_contributing').toBe(1);
      return summary(orderedBook.chapters);
    }, { hard: true });

    await c.check(owner, 'Order: book-api accepts checkout\'s order call', async () => {
      const res = await orderScript('order', bookIdOf(bookUrl), contributionId);
      await c.info('Order', `order_id ${res.order_id} (user ${res.user_id})`);
      return JSON.stringify(res);
    }, { hard: true, note: 'No payment locally: lib/order-book.js makes the call checkout-api makes after a purchase (PUT /v3.2/books/<user>/<book>?isSystemCall=true with is_editable: false and order).' });

    await c.check(owner, 'Order closes the contribution link (allow_contributing = 0)', async () => {
      await expect.poll(() => linkState(contributionId), { timeout: 20000, message: 'contributions.allow_contributing' }).toBe(0);
    }, { note: 'book-api calls contribution-api (CONTRIBUTIONS_API in book-api .env) when the order is saved.' });

    await c.check(owner, 'Ordered book: no invite button and no notifications', async () => {
      await owner.goto(bookUrl);
      await expect(owner.locator('[data-update-page-id]').first()).toBeVisible({ timeout: 60000 });
      await expect(owner.getByRole('button', { name: 'Book settings' })).toBeVisible({ timeout: 30000 });
      await owner.waitForTimeout(3000);
      await expect(owner.getByRole('button', { name: 'Invite collaborator' })).toHaveCount(0);
      await expect.soft(owner.getByRole('button', { name: 'Notifications' }), 'bell (shows only for a promo)').toHaveCount(0);
    });
  });

  // ------------------------------------------------------------------
  const lateCtx = await browser.newContext(); // someone who still has the friend link
  const late = await lateCtx.newPage();
  if (env.CAN_ORDER) await c.stage(STAGES[10], async () => {
    await c.check(late, 'Friend link: "This book has been ordered"', async () => {
      await late.goto(link);
      const status = late.getByTestId('contribution-status-ordered');
      await expect(status).toBeVisible({ timeout: 60000 });
      await expect.soft(status).toContainText('This book has been ordered');
      await expect.soft(status).toContainText('Photos can’t be added once a book is ordered.');
      await expect(late.getByTestId('contribution-share-photos')).toHaveCount(0);
    });

    await c.check(phone, 'Device link: "This book has been ordered"', async () => {
      // The phone is still on this link (with its #email fragment): going to the
      // same URL would only jump to the fragment, so leave the page first.
      await phone.goto('about:blank');
      await phone.goto(deviceLink);
      await expect(phone.getByTestId('contribution-status-ordered')).toBeVisible({ timeout: 60000 });
      await expect(phone.getByTestId('contribution-share-photos')).toHaveCount(0);
      await expect.soft(phone.getByTestId('contribution-invite')).toHaveCount(0);
    });
  });

  // ------------------------------------------------------------------
  let copyUrl = '';
  if (env.CAN_ORDER) await c.stage(STAGES[11], async () => {
    await c.check(owner, 'Book settings → Duplicate book → "Create Duplicate" opens the copy', async () => {
      await owner.getByRole('button', { name: 'Book settings' }).click();
      await owner.getByText('Duplicate book', { exact: true }).first().click();
      await expect(owner.getByText('Duplicate this book', { exact: true })).toBeVisible();
      // The dialog sits outside the accessibility tree.
      await owner.getByText('Create Duplicate', { exact: true }).click();
      await owner.waitForURL((u) => /\/books\/[^/]+\/update/.test(u.pathname) && !u.pathname.includes(bookIdOf(bookUrl)), { timeout: 2 * 60 * 1000 });
      copyUrl = owner.url().split('?')[0];
      await c.info('Copy', copyUrl);
      await expect(owner.locator('[data-update-page-id]').first()).toBeVisible({ timeout: 60000 });
      return copyUrl;
    }, { hard: true });

    await c.check(owner, 'Copy: same chapters and photos as the ordered book', async () => {
      await expect.poll(async () => (await readBook(owner)).chapters.length, { timeout: 30000 }).toBe(4);
      await owner.waitForTimeout(3000);
      const copy = await readBook(owner);
      expect(ordered(copy)).toEqual(ordered(orderedBook));
      return summary(copy.chapters);
    });

    await c.check(owner, 'Copy turns the link back on (allow_contributing = 1)', async () => {
      await expect.poll(() => linkState(contributionId), { timeout: 30000, message: 'contributions.allow_contributing' }).toBe(1);
    }, { hard: true, note: 'Test plan 9.5: the copy\'s update view reopens the story\'s link (story-contribution?action=reopen).' });

    await c.check(owner, 'Copy: invite button and bell; "Invite a friend" gives the same link', async () => {
      await expect(owner.getByRole('button', { name: 'Notifications' })).toBeVisible();
      await owner.getByRole('button', { name: 'Invite collaborator' }).click();
      await owner.getByText('Invite a friend to share photos').click();
      await expect(owner.locator('#inviteShareLink')).toHaveValue(env.UPLOAD_LINK_RE, { timeout: 30000 });
      expect(await owner.locator('#inviteShareLink').inputValue()).toBe(link);
      await owner.keyboard.press('Escape');
    }, { note: 'A copy keeps the story, so it shares the story\'s one contribution link.' });

    await c.check(late, 'The shared friend link works again', async () => {
      await late.goto(link);
      await expect(late.getByTestId('contribution-invite')).toBeVisible({ timeout: 60000 });
      await expect(late.getByTestId('contribution-share-photos')).toBeVisible();
      await expect(late.getByTestId('contribution-status-ordered')).toHaveCount(0);
    }, { hard: true });
  });

  // ------------------------------------------------------------------
  const ANA_EMAIL = env.email('guest2');
  const ana = env.COPY_GUEST;
  if (env.CAN_ORDER) await c.info('Second guest', `${ana.firstName} ${ana.lastName} <${ANA_EMAIL}>`);
  if (env.CAN_ORDER) await c.stage(STAGES[12], async () => {
    await c.check(late, 'Second guest adds 2 Sep 27 photos and sends them', async () => {
      await late.getByTestId('contribution-share-photos').click();
      await late.getByTestId('upload-step-file-input').waitFor({ state: 'attached' });
      await late.getByTestId('upload-step-file-input').setInputFiles(env.COPY_GUEST_PHOTOS);
      await waitNextEnabled(late);
      await late.getByTestId('launcher-cta-next-button').click(); // Review chapters
      await expect(late.getByTestId('contribution-review-step')).toBeVisible();
      const chapters = await readChapters(late);
      expect(chapters.map((ch) => [ch.date, ch.photos])).toEqual([[ana.chapter.date, ana.chapter.photos]]);
      await late.getByTestId('launcher-cta-next-button').click(); // Looks good, continue
      await late.locator('#details_firstName').fill(ana.firstName);
      await late.locator('#details_lastName').fill(ana.lastName);
      await late.locator('#details_email').fill(ANA_EMAIL);
      await late.getByTestId('launcher-cta-next-button').click();
      await expect(late.locator('#checkEmailTitle')).toHaveText('Check your email');
      const unlocked = await openMagicLinks([[ANA_EMAIL, late]]);
      await expect(late.getByTestId('contribution-done-step')).toBeVisible({ timeout: 3 * 60 * 1000 });
      await expect.soft(late.locator('#doneTitle')).toHaveText(`Thanks, ${ana.firstName}!`);
      return `${summary(chapters)}\n${unlocked}`;
    }, { hard: true });

    let anaItem;
    await c.check(owner, 'Copy\'s bell: "Ana Lopez shared some photos", "2 new photos to review"', async () => {
      for (let i = 0; i < 12; i += 1) {
        await owner.goto(copyUrl);
        await owner.getByRole('button', { name: 'Notifications' }).waitFor();
        if (await owner.getByTestId('notification-dot').waitFor({ timeout: 10000 }).then(() => true, () => false)) break;
        await owner.waitForTimeout(5000);
      }
      await expect(owner.getByTestId('notification-dot')).toBeVisible({ timeout: 5000 });
      await openBell(owner);
      anaItem = owner.locator('button[data-contribution-batch]');
      await expect(anaItem).toHaveCount(1);
      await expect(anaItem).toContainText('2 new photos to review');
      await expect.soft(anaItem).toContainText(`${ana.firstName} ${ana.lastName} shared some photos`);
      return (await anaItem.innerText()).replace(/\s+/g, ' ');
    }, { hard: true });

    const page = await ownerCtx.newPage(); // the ordered book, beside the copy
    await c.check(page, 'Ordered book: no bell, no contribution, unchanged', async () => {
      await page.goto(bookUrl);
      await expect(page.locator('[data-update-page-id]').first()).toBeVisible({ timeout: 60000 });
      await expect(page.getByRole('button', { name: 'Book settings' })).toBeVisible({ timeout: 30000 });
      await page.waitForTimeout(3000);
      await expect.soft(page.getByRole('button', { name: 'Notifications' })).toHaveCount(0);
      await expect.soft(page.locator('button[data-contribution-batch]')).toHaveCount(0);
      await expect(page.locator('iframe[title="Story chapters and photos"]')).toHaveCount(0);
      expect(ordered(await readBook(page))).toEqual(ordered(orderedBook));
    });
    await page.close();

    await c.check(owner, 'Copy\'s review: the Sep 27 photos are a new chapter (2 NEW); "Add to book"', async () => {
      await anaItem.click();
      await expect(frame.locator('button.embedded-proposal-done')).toBeEnabled({ timeout: 90000 });
      await expect.soft(frame.getByTestId('organize-header-title')).toHaveText(`${ana.firstName} ${ana.lastName} shared photos`);
      const chapters = await readChapters(frame);
      const sep27 = chapters.find((ch) => ch.date === ana.chapter.date);
      expect(sep27, summary(chapters)).toBeTruthy();
      expect([sep27.photos, sep27.newPhotos]).toEqual([ana.chapter.photos, ana.chapter.photos]);
      expect.soft(chapters.reduce((n, ch) => n + ch.newPhotos, 0), 'NEW photos in all').toBe(ana.chapter.photos);
      await frame.locator('button.embedded-proposal-done').click();
      await expect(owner.locator('section[role=dialog][aria-label="Edit story"]')).toHaveCount(0, { timeout: 3 * 60 * 1000 });
      await expect.poll(async () => (await readBook(owner)).chapters.length, { timeout: 90000 }).toBe(5);
      return summary(chapters);
    }, { hard: true });

    const copyChecks = async (label) => {
      await c.check(owner, `${label}: the copy has 5 chapters, Sep 27 last with 2 photos`, async () => {
        const copy = await readBook(owner);
        const last = copy.chapters[4];
        await showChapter(owner, last);
        expect(copy.chapters.length, summary(copy.chapters)).toBe(5);
        expect(ordered({ chapters: copy.chapters.slice(0, 4) })).toEqual(ordered(orderedBook));
        expect([last?.date.toUpperCase(), last?.photos]).toEqual([ana.chapter.label, ana.chapter.photos]);
        return `${copy.pages} pages\n${summary(copy.chapters)}`;
      });
    };
    await owner.waitForTimeout(3000);
    await copyChecks('Copy');
    await owner.goto(copyUrl);
    await expect(owner.locator('[data-update-page-id]').first()).toBeVisible({ timeout: 60000 });
    await expect.poll(async () => (await readBook(owner)).chapters.length, { timeout: 30000 }).toBe(5).catch(() => {});
    await owner.waitForTimeout(3000);
    await copyChecks('Copy after reload');

    await c.check(owner, 'Ordered book still has the 4 chapters it was ordered with', async () => {
      await owner.goto(bookUrl);
      await expect(owner.locator('[data-update-page-id]').first()).toBeVisible({ timeout: 60000 });
      await owner.waitForTimeout(3000);
      const book = await readBook(owner);
      expect(ordered(book)).toEqual(ordered(orderedBook));
      return summary(book.chapters);
    });
  });

  // ------------------------------------------------------------------
  // Two guests on the copy's link at the same moment: separate browsers,
  // uploads and sends side by side. Each must become its own batch.
  const pg = env.PARALLEL_GUESTS;
  const pairCtx = await Promise.all(pg.map(() => browser.newContext()));
  const pair = await Promise.all(pairCtx.map((ctx) => ctx.newPage()));
  const pairEmail = pg.map((g) => env.email(g.key));
  const fullName = (g) => `${g.firstName} ${g.lastName}`;
  for (let i = 0; i < pg.length; i += 1) await c.info(`Parallel guest ${i + 1}`, `${fullName(pg[i])} <${pairEmail[i]}>`);
  let copyBefore = null;

  // Locally on the copy (stage 12); elsewhere on the book itself.
  const target = copyUrl || bookUrl;
  const targetName = copyUrl ? 'Copy' : 'Book';
  await c.stage(STAGES[13], async () => {
    await c.check(pair[0], 'Both guests open the link and upload 2 photos each, at the same time', async () => {
      await owner.goto(target);
      await expect(owner.locator('[data-update-page-id]').first()).toBeVisible({ timeout: 60000 });
      // Pages render in stages: wait until the chapter count settles.
      let last = -1;
      await expect.poll(async () => {
        const n = (await readBook(owner)).chapters.length;
        const settled = n > 0 && n === last;
        last = n;
        return settled;
      }, { timeout: 60000, intervals: [3000] }).toBe(true);
      copyBefore = await readBook(owner);
      const reviews = await Promise.all(pg.map(async (g, i) => {
        const p = pair[i];
        await p.goto(link);
        await p.getByTestId('contribution-share-photos').click({ timeout: 60000 });
        await p.getByTestId('upload-step-file-input').waitFor({ state: 'attached' });
        await p.getByTestId('upload-step-file-input').setInputFiles(g.photos);
        await waitNextEnabled(p);
        await p.getByTestId('launcher-cta-next-button').click(); // Review chapters
        await expect(p.getByTestId('contribution-review-step')).toBeVisible();
        return readChapters(p);
      }));
      reviews.forEach((chapters, i) => {
        expect(chapters.map((ch) => [ch.date, ch.photos]), fullName(pg[i])).toEqual([[pg[i].chapter.date, pg[i].chapter.photos]]);
      });
      return reviews.map((chapters, i) => `${fullName(pg[i])}: ${summary(chapters)}`).join('\n');
    }, { hard: true });

    await c.check(pair[1], 'Both fill in their details and press Send at the same time', async () => {
      await Promise.all(pg.map(async (g, i) => {
        const p = pair[i];
        await p.getByTestId('launcher-cta-next-button').click(); // Looks good, continue
        await p.locator('#details_firstName').fill(g.firstName);
        await p.locator('#details_lastName').fill(g.lastName);
        await p.locator('#details_email').fill(pairEmail[i]);
      }));
      await Promise.all(pair.map((p) => p.getByTestId('launcher-cta-next-button').click()));
      await Promise.all(pair.map((p) => expect(p.locator('#checkEmailTitle')).toHaveText('Check your email')));
      // Both open their emails' links: their photos send side by side.
      return openMagicLinks(pairEmail.map((email, i) => [email, pair[i]]));
    }, { hard: true });

    for (let i = 0; i < pg.length; i += 1) {
      await c.check(pair[i], `${fullName(pg[i])}: "Thanks, ${pg[i].firstName}!" and 2 photos sent`, async () => {
        const done = pair[i].getByTestId('contribution-done-step');
        await expect(done).toBeVisible({ timeout: 3 * 60 * 1000 });
        await expect.soft(pair[i].locator('#doneTitle')).toHaveText(`Thanks, ${pg[i].firstName}!`);
        await expect.soft(done).toContainText('Your 2 photos have been sent');
      }, { hard: true });
    }

    await c.check(owner, `${targetName}'s bell: two separate items, one per guest, 2 photos each`, async () => {
      const items = owner.locator('button[data-contribution-batch]');
      for (let i = 0; i < 12; i += 1) {
        await owner.goto(target);
        await owner.getByRole('button', { name: 'Notifications' }).waitFor();
        await owner.getByTestId('notification-dot').waitFor({ timeout: 10000 }).catch(() => {});
        await openBell(owner);
        if (await items.count() >= 2) break;
        await owner.waitForTimeout(5000);
      }
      await expect(items).toHaveCount(2);
      for (const g of pg) {
        const item = items.filter({ hasText: `${fullName(g)} shared some photos` });
        await expect(item, fullName(g)).toHaveCount(1);
        await expect.soft(item).toContainText('2 new photos to review');
      }
      const ids = await items.evaluateAll((els) => els.map((e) => e.getAttribute('data-contribution-batch')));
      expect(new Set(ids).size, 'distinct batch ids').toBe(2);
      return (await items.allInnerTexts()).map((t) => t.replace(/\s+/g, ' ')).join('\n');
    }, { hard: true });

    for (let i = 0; i < pg.length; i += 1) {
      const g = pg[i];
      await c.check(owner, `Review ${fullName(g)}'s photos: only theirs are NEW (Sep ${g.chapter.date.slice(-2)}); "Add to book"`, async () => {
        const items = owner.locator('button[data-contribution-batch]');
        if (!(await items.first().isVisible().catch(() => false))) await openBell(owner);
        await items.filter({ hasText: fullName(g) }).click();
        await expect(frame.locator('button.embedded-proposal-done')).toBeEnabled({ timeout: 90000 });
        await expect.soft(frame.getByTestId('organize-header-title')).toHaveText(`${fullName(g)} shared photos`);
        const chapters = await readChapters(frame);
        const mine = chapters.find((ch) => ch.date === g.chapter.date);
        expect(mine, summary(chapters)).toBeTruthy();
        expect([mine.photos, mine.newPhotos]).toEqual([g.chapter.photos, g.chapter.photos]);
        expect(chapters.reduce((n, ch) => n + ch.newPhotos, 0), 'NEW photos in all (the other guest\'s are not here)').toBe(g.chapter.photos);
        const before = (await readBook(owner)).chapters.length;
        await frame.locator('button.embedded-proposal-done').click();
        await expect(owner.locator('section[role=dialog][aria-label="Edit story"]')).toHaveCount(0, { timeout: 3 * 60 * 1000 });
        await expect.poll(async () => (await readBook(owner)).chapters.length, { timeout: 90000 }).toBe(before + 1);
        await owner.waitForTimeout(3000);
        return summary(chapters);
      }, { hard: true });
    }

    await c.check(owner, 'Bell: no items left', async () => {
      await openBell(owner);
      await expect(owner.locator('button[data-contribution-batch]')).toHaveCount(0);
      await owner.keyboard.press('Escape');
    });

    const parallelChecks = async (label) => {
      await c.check(owner, `${label}: ${copyBefore.chapters.length + 2} chapters; Sep 21 and Sep 23 have 2 photos each; the rest unchanged`, async () => {
        const copy = await readBook(owner);
        const byDate = (date) => copy.chapters.find((ch) => ch.date.toUpperCase() === date);
        for (const g of pg) await showChapter(owner, byDate(g.chapter.label));
        expect(copy.chapters.length, summary(copy.chapters)).toBe(copyBefore.chapters.length + 2);
        for (const g of pg) expect(byDate(g.chapter.label)?.photos, g.chapter.label).toBe(g.chapter.photos);
        const others = copy.chapters.filter((ch) => !pg.some((g) => ch.date.toUpperCase() === g.chapter.label));
        expect(ordered({ chapters: others })).toEqual(ordered(copyBefore));
        return `${copy.pages} pages\n${summary(copy.chapters)}`;
      });
    };
    await parallelChecks(targetName);
    await owner.goto(target);
    await expect(owner.locator('[data-update-page-id]').first()).toBeVisible({ timeout: 60000 });
    await expect.poll(async () => (await readBook(owner)).chapters.length, { timeout: 30000 }).toBe(copyBefore.chapters.length + 2).catch(() => {});
    await owner.waitForTimeout(3000);
    await parallelChecks(`${targetName} after reload`);

    if (orderedBook) await c.check(owner, 'Ordered book is still unchanged', async () => {
      await owner.goto(bookUrl);
      await expect(owner.locator('[data-update-page-id]').first()).toBeVisible({ timeout: 60000 });
      await owner.waitForTimeout(3000);
      expect(ordered(await readBook(owner))).toEqual(ordered(orderedBook));
    });
  });

  // ------------------------------------------------------------------
  // A guest who arranges their own chapters (MO-11019 bug reports): photos
  // from two days in one chapter, and photos without a date in a new chapter
  // they give a date and a title.
  const cg = env.CHAPTER_GUEST;
  const cgEmail = env.email(cg.key);
  const cgCtx = await browser.newContext();
  const cgPage = await cgCtx.newPage();
  const cgUndated = undatedCopies(cg.undatedFrom, stamp);
  await c.info('Chapter guest', `${fullName(cg)} <${cgEmail}>`);
  const cgItems = cgPage.locator('[data-testid^=organize-section-item-]');
  const cgItem = (id) => cgPage.getByTestId(`organize-section-item-${id}`);
  let beforeChapters = 0;
  let cgReview = [];
  await c.stage(STAGES[14], async () => {
    await c.check(cgPage, 'Guest uploads 6 photos: 2 on Sep 24, 2 on Sep 26, 2 without a date', async () => {
      await cgPage.goto(link);
      await cgPage.getByTestId('contribution-share-photos').click({ timeout: 60000 });
      await cgPage.getByTestId('upload-step-file-input').waitFor({ state: 'attached' });
      await cgPage.getByTestId('upload-step-file-input').setInputFiles([...cg.dayOne, ...cg.dayTwo, ...cgUndated]);
      await waitNextEnabled(cgPage);
      await cgPage.getByTestId('launcher-cta-next-button').click(); // Review chapters
      await expect(cgPage.getByTestId('contribution-review-step')).toBeVisible();
      const chapters = await readChapters(cgPage);
      expect(chapters.filter((ch) => ch.date).map((ch) => [ch.date, ch.photos]), summary(chapters))
        .toEqual([[cg.multiDay.date, 2], [cg.multiDay.dayTwo, 2]]);
      expect(chapters.filter((ch) => !ch.date).reduce((n, ch) => n + ch.photos, 0), 'photos without a date').toBe(2);
      return summary(chapters);
    }, { hard: true });

    await c.check(cgPage, `Guest moves the Sep 26 photos into the Sep 24 chapter and names it "${cg.multiDay.title}"`, async () => {
      const chapters = await readChapters(cgPage);
      const oneId = await sectionIdOf(cgItems.nth(chapters.findIndex((ch) => ch.date === cg.multiDay.date)));
      const twoId = await sectionIdOf(cgItems.nth(chapters.findIndex((ch) => ch.date === cg.multiDay.dayTwo)));
      for (let i = 0; i < 2; i += 1) await movePhoto(cgPage, cgItem(twoId).locator('.photo-card').first(), oneId);
      await cgItem(oneId).locator('input[id^=sectionTitleInput_]').fill(cg.multiDay.title);
      await expect(cgItem(oneId).locator('.photo-card')).toHaveCount(cg.multiDay.photos);
      return summary(await readChapters(cgPage));
    }, { hard: true });

    await c.check(cgPage, `Guest puts the 2 undated photos in a new chapter, then dates it (Oct 3) and names it "${cg.undated.title}"`, async () => {
      const tray = cgItems.filter({ hasNot: cgPage.locator('input[id^=sectionDateInput_]') });
      await movePhoto(cgPage, tray.locator('.photo-card').first(), 'new');
      // The new chapter has no date yet, so the photo gets none either.
      const undatedChapterIds = () => cgItems.evaluateAll((els) => els
        .filter((el) => {
          const date = el.querySelector('input[id^=sectionDateInput_]');
          return date && !date.value && el.querySelectorAll('.photo-card').length > 0;
        })
        .map((el) => el.getAttribute('data-testid').replace('organize-section-item-', '')));
      expect(await undatedChapterIds(), 'one new chapter without a date').toHaveLength(1);
      await movePhoto(cgPage, tray.locator('.photo-card').first(), { text: 'No date yet' });
      await expect(tray).toHaveCount(0);
      await cgPage.waitForTimeout(env.AUTOSAVE_WAIT_MS); // the new chapter takes its saved id
      const newIds = await undatedChapterIds();
      expect(newIds, 'the new chapter, now with both photos').toHaveLength(1);
      const chapter = cgItem(newIds[0]);
      await expect(chapter.locator('.photo-card')).toHaveCount(cg.undated.photos);
      await chapter.locator('input[id^=sectionDateInput_]').fill(cg.undated.date);
      await chapter.locator('input[id^=sectionTitleInput_]').fill(cg.undated.title);
      await cgPage.waitForTimeout(env.AUTOSAVE_WAIT_MS);
      const chapters = await readChapters(cgPage);
      const made = chapters.find((ch) => ch.title === cg.undated.title);
      expect([made?.date, made?.photos], summary(chapters)).toEqual([cg.undated.date, cg.undated.photos]);
      expect(chapters.filter((ch) => !ch.date).reduce((n, ch) => n + ch.photos, 0), 'photos left without a chapter date').toBe(0);
      return summary(chapters);
    }, { hard: true });

    await c.check(cgPage, '"Looks good, continue" goes straight to Send: no "Some photos don\'t have a date" question', async () => {
      await cgPage.getByTestId('launcher-cta-next-button').click();
      await expect(cgPage.getByTestId('contribution-details-step')).toBeVisible({ timeout: 15000 });
      await expect(cgPage.getByText(/Some photos don.t have a date/)).toHaveCount(0);
      return await cgPage.getByTestId('contribution-details-summary').innerText().catch(() => '');
    }, { hard: true, note: 'Before the fix the guest was asked to date photos that sat in a chapter they had already dated.' });

    await c.check(cgPage, `Send: "Thanks, ${cg.firstName}!" and 6 photos sent`, async () => {
      await cgPage.locator('#details_firstName').fill(cg.firstName);
      await cgPage.locator('#details_lastName').fill(cg.lastName);
      await cgPage.locator('#details_email').fill(cgEmail);
      await cgPage.getByTestId('launcher-cta-next-button').click();
      await expect(cgPage.locator('#checkEmailTitle')).toHaveText('Check your email');
      const unlocked = await openMagicLinks([[cgEmail, cgPage]]);
      const done = cgPage.getByTestId('contribution-done-step');
      await expect(done).toBeVisible({ timeout: 3 * 60 * 1000 });
      await expect.soft(cgPage.locator('#doneTitle')).toHaveText(`Thanks, ${cg.firstName}!`);
      await expect.soft(done).toContainText('Your 6 photos have been sent');
      return unlocked;
    }, { hard: true, note: MAGIC_NOTE });

    await c.check(owner, `${targetName}: the owner opens ${fullName(cg)}'s photos from the bell`, async () => {
      const item = owner.locator('button[data-contribution-batch]').filter({ hasText: `${fullName(cg)} shared some photos` });
      for (let i = 0; i < 12; i += 1) {
        await owner.goto(target);
        await owner.getByRole('button', { name: 'Notifications' }).waitFor();
        await owner.getByTestId('notification-dot').waitFor({ timeout: 10000 }).catch(() => {});
        await openBell(owner);
        if (await item.count()) break;
        await owner.waitForTimeout(5000);
      }
      await expect(item).toHaveCount(1);
      await expect.soft(item).toContainText('6 new photos to review');
      await owner.keyboard.press('Escape');
      await expect(owner.locator('[data-update-page-id]').first()).toBeVisible({ timeout: 60000 });
      let last = -1;
      await expect.poll(async () => {
        const n = (await readBook(owner)).chapters.length;
        const settled = n > 0 && n === last;
        last = n;
        return settled;
      }, { timeout: 60000, intervals: [3000] }).toBe(true);
      beforeChapters = (await readBook(owner)).chapters.length;
      await openBell(owner);
      await item.click();
      await expect(frame.locator('button.embedded-proposal-done')).toBeEnabled({ timeout: 90000 });
      cgReview = await readChapters(frame);
      return summary(cgReview);
    }, { hard: true });

    await c.check(owner, `Review: "${cg.multiDay.title}" is one chapter with all 4 photos (Sep 24 and Sep 26), dated Sep 24`, async () => {
      const mine = cgReview.filter((ch) => ch.title === cg.multiDay.title);
      expect(mine, summary(cgReview)).toHaveLength(1);
      expect([mine[0].date, mine[0].photos, mine[0].newPhotos]).toEqual([cg.multiDay.date, cg.multiDay.photos, cg.multiDay.photos]);
    }, { note: 'Before the fix the review split the guest\'s chapter by day, into two chapters.' });

    await c.check(owner, `Review: "${cg.undated.title}" has the 2 photos without a date, dated Oct 3; none in Unsorted`, async () => {
      const mine = cgReview.find((ch) => ch.title === cg.undated.title);
      expect(mine, summary(cgReview)).toBeTruthy();
      expect([mine.date, mine.photos, mine.newPhotos]).toEqual([cg.undated.date, cg.undated.photos, cg.undated.photos]);
      expect(cgReview.filter((ch) => !ch.date).reduce((n, ch) => n + ch.newPhotos, 0), 'NEW photos without a chapter date').toBe(0);
      expect(cgReview.reduce((n, ch) => n + ch.newPhotos, 0), 'NEW photos in all').toBe(6);
    }, { note: 'Before the fix these photos went to Unsorted.' });

    await c.check(owner, '"Add to book": the book gets the 2 new chapters', async () => {
      await frame.locator('button.embedded-proposal-done').click();
      await expect(owner.locator('section[role=dialog][aria-label="Edit story"]')).toHaveCount(0, { timeout: 3 * 60 * 1000 });
      await expect.poll(async () => (await readBook(owner)).chapters.length, { timeout: 90000 }).toBe(beforeChapters + 2);
      await owner.waitForTimeout(3000);
    }, { hard: true });

    const guestChapterChecks = async (label) => {
      await c.check(owner, `${label}: "${cg.multiDay.title}" (Sep 24, 4 photos) and "${cg.undated.title}" (Oct 3, 2 photos)`, async () => {
        const book = await readBook(owner);
        const multi = book.chapters.find((ch) => ch.title === cg.multiDay.title);
        const undated = book.chapters.find((ch) => ch.title === cg.undated.title);
        await showChapter(owner, multi);
        expect([multi?.date.toUpperCase(), multi?.photos], summary(book.chapters)).toEqual([cg.multiDay.label, cg.multiDay.photos]);
        expect([undated?.date.toUpperCase(), undated?.photos], summary(book.chapters)).toEqual([cg.undated.label, cg.undated.photos]);
        return `${book.pages} pages\n${summary(book.chapters)}`;
      });
      await c.check(owner, `${label}: "${cg.multiDay.title}" sits by its own date, between the Sep 23 and Sep 25 chapters`, async () => {
        const dates = (await readBook(owner)).chapters.map((ch) => ch.date.toUpperCase());
        const at = dates.indexOf(cg.multiDay.label);
        expect(at, dates.join('\n')).toBeGreaterThan(dates.indexOf('SEPTEMBER 23, 2026'));
        expect(at, dates.join('\n')).toBeLessThan(dates.indexOf(env.GUEST.chapter.label));
      }, { note: 'Its photos run from Sep 24 to Sep 26; placed by the middle of its photos it landed after Sep 25.' });
    };
    await guestChapterChecks(targetName);
    await owner.goto(target);
    await expect(owner.locator('[data-update-page-id]').first()).toBeVisible({ timeout: 60000 });
    await expect.poll(async () => (await readBook(owner)).chapters.length, { timeout: 30000 }).toBe(beforeChapters + 2).catch(() => {});
    await owner.waitForTimeout(3000);
    await guestChapterChecks(`${targetName} after reload`);
  });

  await ownerCtx.close();
  await guestCtx.close();
  await phoneCtx.close();
  await lateCtx.close();
  await Promise.all(pairCtx.map((ctx) => ctx.close()));
  await cgCtx.close();
});
