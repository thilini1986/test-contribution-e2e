// Photos left out at book creation are removed from the story (MO-11106):
//   1. The owner makes a story book with 22 good photos, plus a duplicate, a
//      low-resolution photo (under 320 x 320) and a photo without a date
//      (no duplicate on local: the duplicate filter can't read local photos)
//   2. The book's Library doesn't have the duplicate and the low-resolution
//      photo; the undated (unsorted) photo is still under Unused
//   3. "Edit story" on the book doesn't have them either
//   4. The same after a reload
//
// Run: npm test [env] -j=remove-filtered. No sign-in email has to be opened.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const env = require('../lib/env');
const { checks } = require('../lib/checks');
const { makePhotos } = require('../lib/filtered-photos');

const STAGES = [
  `1. Owner creates a book with ${env.CAN_FILTER_DUPLICATES ? 'a duplicate and ' : ''}a low-resolution photo`,
  '2. The Library has no filtered-out photos',
  '3. Edit story has no filtered-out photos',
  '4. The same after a reload',
];

const OWNER_EMAIL = env.email('filtered');
const UNAVAILABLE = 'Unavailable for print';
const CONTINUE_WITHOUT = 'Continue without them'; // the launcher's "Some photos won't be included"
const DUPLICATED = 'IMG20260922100209.jpg';
const SOURCES = {
  duplicateOf: path.join(env.PHOTO_DIR, DUPLICATED),
  lowResFrom: path.join(env.PHOTO_DIR, 'IMG20260922124206.jpg'),
  undatedFrom: path.join(env.PHOTO_DIR, 'IMG20260925100830.jpg'),
};

const next = (page) => page.getByTestId('launcher-cta-next-button');
const nameOf = (file) => path.basename(file);

/**
 * Remembers the page's own stories-api calls (address and sign-in), and
 * returns a function that reads the story the same way.
 */
function storyReader(page) {
  let last = null;
  page.on('request', (req) => {
    const m = req.url().match(/^(.*\/stories\/[0-9a-f-]{36})(?:[/?]|$)/);
    const { authorization } = req.headers();
    if (m && authorization) last = { url: m[1], authorization };
  });
  return async () => {
    if (!last) throw new Error("The page didn't call stories-api yet.");
    const res = await page.request.get(last.url, { headers: { Authorization: last.authorization } });
    if (!res.ok()) throw new Error(`stories-api answered ${res.status()}`);
    const { data } = await res.json();
    return [...data.sections.flatMap((section) => section.media), ...data.unassigned_media];
  };
}

/** Opens the Library panel (it may already be open). */
async function openLibrary(page) {
  const show = page.getByRole('button', { name: 'Show Library' }).first();
  const panel = page.locator('#story-library-panel');
  await expect(panel).toBeAttached({ timeout: 60000 });
  if (await show.isVisible().catch(() => false)) await show.click();
  await openTab(page, 'Photos');
  // The list comes from the story, through the hidden story editor.
  await expect(panel.locator('[data-story-media-id]').first()).toBeVisible({ timeout: 90000 });
  return panel;
}

async function openTab(page, name) {
  await page.getByRole('navigation', { name: 'Library tabs' }).getByRole('button', { name, exact: true }).click();
}

/** The photos listed under a filter: All photos, Used or Unused. */
async function listed(page, filter) {
  const panel = page.locator('#story-library-panel');
  await panel.getByRole('button', { name: filter, exact: true }).click();
  await page.waitForTimeout(500);
  return panel.locator('[data-story-media-id]').evaluateAll((rows) => rows.map((row) => ({
    name: row.querySelector('strong')?.innerText.trim() || '',
    used: row.dataset.storyPhotoUsed === 'true',
    text: row.innerText.replace(/\s+/g, ' ').trim(),
  })));
}
const names = (rows) => rows.map((r) => r.name).sort();

test('photos left out at book creation are removed from the story', async ({ browser }, testInfo) => {
  const c = checks(testInfo, STAGES);
  await c.info('Environment', `${env.ENV} · ${env.MOMENTS_URL}`);
  await c.info('Owner', OWNER_EMAIL);
  for (const f of [...env.OWNER_PHOTOS, ...Object.values(SOURCES)]) {
    if (!fs.existsSync(f)) throw new Error(`Missing test photo ${f}`);
  }
  const special = makePhotos(testInfo.outputPath('photos'), SOURCES);
  const duplicate = nameOf(special.duplicate);
  const lowRes = nameOf(special.lowRes);
  const undated = nameOf(special.undated);
  const extra = [...(env.CAN_FILTER_DUPLICATES ? [special.duplicate] : []), special.lowRes, special.undated];
  const photos = [...env.OWNER_PHOTOS, ...extra];
  const good = env.OWNER_PHOTOS.map(nameOf);
  // Either copy of the duplicate may be the one that is kept.
  const unique = good.filter((n) => !env.CAN_FILTER_DUPLICATES || n !== DUPLICATED);

  const page = await (await browser.newContext()).newPage();
  const readStory = storyReader(page);
  let bookUrl = '';

  // ------------------------------------------------------------------
  await c.stage(STAGES[0], async () => {
    await c.check(page, `Upload: ${photos.length} photos (${good.length} good${env.CAN_FILTER_DUPLICATES ? ', 1 duplicate' : ''}, 1 low resolution, 1 without a date)`, async () => {
      await page.goto(env.LAUNCHER_URL);
      await page.getByTestId('upload-step-file-input').waitFor({ state: 'attached' });
      await page.getByTestId('upload-step-file-input').setInputFiles(photos);
      await page.getByTestId('upload-step-tutorial-skip').click({ timeout: 5000 }).catch(() => {});
      await expect(page.getByText(`${photos.length} photos`, { exact: true })).toBeVisible();
      await expect(next(page)).toBeEnabled({ timeout: 4 * 60 * 1000 });
      return `${env.CAN_FILTER_DUPLICATES ? `duplicate of ${DUPLICATED}: ${duplicate}\n` : ''}low resolution: ${lowRes}\nno date: ${undated}`;
    }, { hard: true, note: env.CAN_FILTER_DUPLICATES ? '' : 'No duplicate on local: the duplicate filter runs on AWS and cannot read local photos. qa, rc and prod test it.' });

    await c.check(page, 'Organize: every photo is in the story before the book is created', async () => {
      await next(page).click();
      await expect(page.getByTestId('organize-header-title')).toHaveText('Organize your story');
      await page.getByTestId('onboard-skip').click({ timeout: 10000 }).catch(() => {});
      const counts = () => page.locator('[data-testid^=organize-section-item-]').evaluateAll((els) => els.map((s) => [
        s.querySelector('input[id^=sectionDateInput_]')?.value || 'unsorted',
        s.querySelectorAll('.photo-card').length,
      ]).sort());
      await expect.poll(counts, { timeout: 30000 }).toEqual([['2026-09-20', 2], ['2026-09-22', photos.length - 3], ['unsorted', 1]]);
    }, { hard: true });

    await c.check(page, 'Cover: title and a cover photo', async () => {
      await next(page).click();
      // Going on with a photo in the unsorted tray asks for a confirmation.
      const title = page.locator('#coverTitleInput');
      const goOn = page.getByRole('button', { name: CONTINUE_WITHOUT });
      await expect(title.or(goOn).first()).toBeVisible();
      if (await goOn.isVisible()) await goOn.click();
      await title.fill('E2E Filtered Photos');
      await next(page).click(); // Next: cover design
      await page.getByText('One of my photos', { exact: true }).click();
      await page.locator('[data-testid^=book-cover-picker-item-]').nth(0).click();
      await expect(page.locator('.book-cover-picker-modal')).toBeHidden();
      for (const label of [/cover title/i, /cover color/i, /^Done$/]) {
        await expect(next(page)).toHaveText(label);
        await next(page).click();
      }
      await expect(page.getByText("You're ready to create your book!")).toBeVisible();
    }, { hard: true });

    await c.check(page, 'Every photo is processed', async () => {
      const ready = async () => (await readStory())
        .filter((m) => m.assets.some((a) => a.asset_type === 'original' && a.url)).length;
      await expect.poll(ready, { timeout: 4 * 60 * 1000, intervals: [2000] }).toBe(photos.length);
    }, { hard: true, note: 'A photo still being processed is left out of the book without being filtered, so the test waits first.' });

    await c.check(page, 'Create account and create the book', async () => {
      await expect(next(page)).toBeEnabled({ timeout: 4 * 60 * 1000 });
      await next(page).click(); // Create book preview
      await page.getByTestId('auth-tab-signup').click();
      await page.getByTestId('auth-signup-email-input').fill(OWNER_EMAIL);
      await next(page).click();
      await page.waitForURL(/\/books\/[^/]+\/update/, { timeout: 3 * 60 * 1000 });
      await expect(page.locator('[data-update-page-id]').first()).toBeVisible({ timeout: 60000 });
      bookUrl = page.url().split('?')[0];
      await c.info('Book', bookUrl);
      return bookUrl;
    }, { hard: true });
  });

  // ------------------------------------------------------------------
  const checkLibrary = async () => {
    await c.check(page, 'Library > Photos opens', () => openLibrary(page).then(() => {}), { hard: true });

    // "All photos" is everything in the story, so a photo missing here was
    // really removed from the story, not only hidden in the Unused tab.
    let all = [];
    await c.check(page, 'All photos: the low-resolution photo was removed from the story', async () => {
      all = await listed(page, 'All photos');
      expect(names(all)).not.toContain(lowRes);
      return `${all.length} photos in the story`;
    });

    if (env.CAN_FILTER_DUPLICATES) {
      await c.check(page, 'All photos: only one of the two duplicates is left in the story', async () => {
        const pair = names(all).filter((n) => n === DUPLICATED || n === duplicate);
        expect(pair, 'the photo and its duplicate').toHaveLength(1);
        return `kept: ${pair[0]}`;
      });
    }

    await c.check(page, 'All photos: every other photo is still in the story', async () => {
      const got = names(all);
      expect([...unique, undated].filter((n) => !got.includes(n)), 'missing photos').toEqual([]);
    });

    await c.check(page, `Used: the ${good.length} good photos are in the book`, async () => {
      const used = names(await listed(page, 'Used'));
      expect(unique.filter((n) => !used.includes(n)), 'missing photos').toEqual([]);
      expect(used).not.toContain(lowRes);
      expect(used).toHaveLength(good.length);
    });

    await c.check(page, 'Unused: only the unsorted photo is listed', async () => {
      const unused = await listed(page, 'Unused');
      expect(names(unused)).toEqual([undated]);
      return unused.map((r) => r.text).join('\n');
    });

    await c.check(page, `"${UNAVAILABLE}" isn't shown in Photos or Story`, async () => {
      const panel = page.locator('#story-library-panel');
      await listed(page, 'All photos');
      await expect.soft(panel.getByText(UNAVAILABLE), 'Photos tab').toHaveCount(0, { timeout: 2000 });
      // The Story tab can be switched off (STORY_LIBRARY_TABS).
      const storyTab = page.getByRole('navigation', { name: 'Library tabs' }).getByRole('button', { name: 'Story', exact: true });
      if (!(await storyTab.isVisible())) return 'The Story tab is off in this environment.';
      await storyTab.click();
      await page.waitForTimeout(500);
      await expect.soft(panel.getByText(UNAVAILABLE), 'Story tab').toHaveCount(0, { timeout: 2000 });
    });
  };

  const checkEditStory = async () => {
    const dialog = page.locator('section[role=dialog][aria-label="Edit story"]');
    const frame = page.frameLocator('iframe[title="Story chapters and photos"]');
    let cards = [];

    await c.check(page, 'Edit story opens from the book with the story\'s photos', async () => {
      // The header's button; the Library's Story tab has one with the same name.
      await page.locator('button:not(#story-library-panel *)').filter({ hasText: /^\s*Edit story\s*$/, visible: true }).first().click();
      await expect(frame.getByTestId('organize-header-title')).toBeVisible({ timeout: 90000 });
      const read = () => frame.locator('[data-testid^=organize-section-item-] .photo-card').evaluateAll((els) => els.map((el) => ({
        name: el.querySelector('img')?.alt || '',
        unsorted: !el.closest('[data-testid^=organize-section-item-]').querySelector('input[id^=sectionDateInput_]')?.value,
      })));
      // Every card needs its image first: the name comes from it.
      await expect.poll(async () => {
        cards = await read();
        return cards.length > 0 && cards.every((card) => card.name);
      }, { timeout: 60000 }).toBe(true);
      return `${cards.length} photos`;
    }, { hard: true });

    await c.check(page, `Edit story: no ${env.CAN_FILTER_DUPLICATES ? 'duplicate or ' : ''}low-resolution photo`, async () => {
      expect(names(cards)).not.toContain(lowRes);
      if (env.CAN_FILTER_DUPLICATES) {
        const pair = names(cards).filter((n) => n === DUPLICATED || n === duplicate);
        expect(pair, 'the photo and its duplicate').toHaveLength(1);
      }
    });

    await c.check(page, `Edit story: the ${good.length} good photos are in chapters, the undated one is unsorted`, async () => {
      const inChapters = names(cards.filter((card) => !card.unsorted));
      expect(unique.filter((n) => !inChapters.includes(n)), 'missing photos').toEqual([]);
      expect(inChapters).toHaveLength(good.length);
      expect(names(cards.filter((card) => card.unsorted))).toEqual([undated]);
    });

    await c.check(page, 'Edit story closes without asking to save or discard', async () => {
      await page.getByRole('button', { name: 'Close story editor' }).click();
      await expect(dialog).toHaveCount(0);
    }, { hard: true });
  };

  await c.stage(STAGES[1], async () => {
    await checkLibrary();
    await c.check(page, 'The new book is in sync with its story (no "story changed" notice)', async () => {
      await expect(page.locator('[class*=storySyncNotice]')).toHaveCount(0, { timeout: 5000 });
    }, { note: 'The photos must be removed before the book is made: afterwards, the book would look out of date.' });
  });

  // ------------------------------------------------------------------
  await c.stage(STAGES[2], checkEditStory);

  // ------------------------------------------------------------------
  await c.stage(STAGES[3], async () => {
    await page.goto(bookUrl);
    await expect(page.locator('[data-update-page-id]').first()).toBeVisible({ timeout: 60000 });
    await checkLibrary();
    await checkEditStory();
  });
});
