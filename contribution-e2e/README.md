# Story book end-to-end tests

Two separate tests (jobs), each with its own command and report:

| Job | Command | Tests |
|---|---|---|
| `contribution` (default) | `npm test <env>` | the whole story contribution flow, below |
| `remove-filtered` | `npm test <env> -j=remove-filtered` | [photos left out at book creation are removed from the story](#remove-filtered) |

## Story contribution

One Playwright test that runs the whole story contribution flow on local, qa, rc or prod and writes a report: each check passed or failed, with its screenshot. The steps below describe a local run; see [Environments](#environments) for the differences elsewhere.

1. **Owner** makes a story book at `https://moments.pastbook.com.local:3014/new/book`:
   - 22 photos from `~/Documents/images/Spain`;
   - 2 chapter titles, 2 chapter stories and a photo caption;
   - a cover;
   - a new account.
2. **Owner** opens the book's update view (`:3011/books/<id>/update`) → Invite collaborator → Invite a friend, and copies the link.
3. **Guest** (a separate browser) opens the link and adds 6 photos:
   - 3 from a day the owner already has, 3 from a new day;
   - names the new chapter, writes its story, captions a photo;
   - sends with name and email; the magic link is opened (see below).
4. **Owner** sees the bell: red dot, "6 new photos to review".
5. **Owner** reviews:
   - the 3 photos merge into the owner's Sep 22 chapter, the other 3 are a new chapter;
   - "Add to book"; the bell item goes away.
6. **The book** has the photos in the right chapters, with the captions, titles and dates. It's checked again after a reload.
7. **Owner's other device** (a third browser, iPhone-sized, not signed in):
   - the owner picks Invite collaborator → "Add photos from another device": the same link plus `?device=1#email=<owner>`, with a different QR code;
   - the phone opens it: "Your book", "Add photos to your book", "Adding to E2E Spain Trip";
   - adds 5 photos: 2 from Sep 20 (the owner's first chapter) and 3 from a new day, Sep 26;
   - Send step: "Sign in to add these to your book", the owner's email filled in, no name fields, "Add to my book";
   - the owner's magic link is opened; "All done!", "Add more photos", no "Create my book".
8. **Owner** sees the bell: red dot, "Your photos from another device are ready", "5 photos to add."; reviews "Photos from your other device":
   - "Your photos" and "Discard photos"; the owner's own photos have no "From" badge;
   - the 2 photos merge into "Arrival in Barcelona", the 3 are a new chapter; "Add to book".
9. **The book** has 4 chapters: "Arrival in Barcelona" with 4 photos, the Sep 26 chapter with 3, and the earlier chapters unchanged. It's checked again after a reload.
10. **The book is ordered.** There's no payment locally: `lib/order-book.js` makes the call checkout-api makes after a purchase (book-api `PUT /v3.2/books/<user>/<book>?isSystemCall=true` with `is_editable: false` and `order`). book-api closes the contribution link (`contributions.allow_contributing = 0`). The ordered book has no invite button and no bell.
11. **The links already shared stop working**: the friend link and the device link both show "This book has been ordered".
12. **Owner duplicates the ordered book** (Book settings → Duplicate book → Create Duplicate):
   - the copy has the same chapters and photos;
   - opening the copy turns the same link back on (`allow_contributing = 1`); its invite dialog gives that link;
   - the friend link works again.
13. **A second guest (Ana Lopez) contributes** 2 photos from Sep 27 through that link:
   - only the copy's bell shows them; the ordered book has no bell, no review and no changes;
   - the owner adds them in the copy: a new Sep 27 chapter (checked again after a reload);
   - the ordered book still has the 4 chapters it was ordered with.
14. **Two guests at the same time** (Lucia Gomez and Marco Rossi, two more browsers) open the copy's link together:
   - they upload 2 photos each (Sep 21 and Sep 23) and press Send at the same moment;
   - the copy's bell shows two separate items, one per guest;
   - the owner reviews each on its own (only that guest's photos are NEW) and adds both: 2 new chapters, the rest unchanged, after a reload too; the ordered book stays unchanged.
15. **A guest arranges their own chapters** (Mia Chen, on the copy; on qa, rc and prod on the book):
   - uploads 2 photos from Sep 24, 2 from Sep 26 and 2 without a date (copies the test makes without their EXIF, `lib/undated-photos.js`);
   - moves the Sep 26 photos into the Sep 24 chapter and names it "Markets and museums";
   - moves the undated photos into a new chapter with "Move to a chapter", then gives it a date (Oct 3) and a name, "Coffee stop";
   - "Looks good, continue" goes straight to Send: no "Some photos don't have a date" question;
   - the owner's review has "Markets and museums" as one chapter with all 4 photos, dated Sep 24, and "Coffee stop" dated Oct 3 with the 2 undated photos (none in Unsorted);
   - after "Add to book" the book has both chapters, after a reload too.

Every run creates new accounts and a new book. Locally the addresses are `e2e.<who>.<time>@example.com`; on qa, rc and prod they come from `E2E_EMAIL` (see below).

## Run

You need Node 20 or later, and Google Chrome installed (Playwright uses it; no browser download).

```bash
cd ~/code/tests/contribution-e2e
nvm use 20                  # or: export PATH=$HOME/.nvm/versions/node/v20.19.0/bin:$PATH
npm install                 # first time only

npm test                    # local, headless, about 8-9 minutes
npm test qa                 # or rc, prod
npm run test:headed local   # watch it in a browser window
npm run test:headed qa      # (rc, prod)
TRACE=1 npm test            # also record Playwright's trace (off by default, see below)

npm run report qa           # open that environment's last report (default local)

# the remove-filtered test, on its own (any environment, headed or not)
npm test local -j=remove-filtered
npm run test:headed rc -j=remove-filtered
npm run report rc -j=remove-filtered
```

- **`report/<env>/index.html`**: the summary for each environment (local, qa, rc, prod), kept until that environment runs again. Each stage opens and closes, and checks are numbered (3.1, 3.2, …). It shows pass/fail, the error and a screenshot. Click a screenshot to enlarge it; "Failed only" filters, "Expand all" / "Collapse all" open or close the stages.
- **`npx playwright show-report`**: Playwright's own report, for the last run. Run with `TRACE=1` to get the trace there (every action, network call and DOM snapshot) when the test fails. It's off by default: over this long run with several browsers, saving it sometimes fails with `ENOENT … .network` and marks a passing run failed.
- `npm test qa --list` (or any Playwright option after the environment) is passed through to Playwright.

## remove-filtered

MO-11106: duplicates and low-resolution photos are left out of a new book, and must not stay in its story (they showed in Library > Photos > Unused as "Unavailable for print"). It takes 1-2 minutes, and no sign-in email has to be opened (qa, rc and prod still need `E2E_EMAIL` for the new account's address).

1. **Owner** makes a book from the same 22 photos, plus three the test makes itself (`lib/filtered-photos.js`, uses macOS `sips`):
   - `e2e-duplicate.jpg`: an exact copy of one of the 22;
   - `e2e-low-res.jpg`: 168 x 300, under the 320 x 320 minimum for print;
   - `e2e-undated.jpg`: a good photo without a date, so it stays in "Unsorted photos".
2. **The book's Library** (Photos tab):
   - All photos (everything in the story): no low-resolution photo, only one of the two duplicates, every other photo still there;
   - Used: the 22 good photos;
   - Unused: only the unsorted photo;
   - "Unavailable for print" isn't shown in Photos or Story;
   - the new book doesn't say its story has changed.
3. **Edit story**, opened from the book: no low-resolution photo and no second copy of the duplicate; the 22 good photos are in their chapters and the undated one is unsorted. Closing it asks nothing, as nothing changed.
4. **The same after a reload**, in the Library and in Edit story.

**No duplicate on local.** The duplicate filter runs on AWS and can't open local photos, so locally both copies always stay in the book. The low-resolution filter does run locally.

The report is `report/<env>-remove-filtered/index.html`; the contribution test's report isn't touched.

## Environments

| Env | URL | Needs |
|---|---|---|
| local | `https://moments.pastbook.com.local:3014/new/book` | all local services running (moments-frontend, launcher-frontend, stories-api with contribution-api, auth-user-api, book-api, …) |
| qa | `https://moments.qa.testing.pastbook.com` | VPN |
| rc | `https://moments.rc.testing.pastbook.com` | VPN |
| prod | `https://moments.pastbook.com` | sometimes VPN |

`run.js` checks the environment answers before the browser starts ("Can't reach … Is the VPN on?").

**Sign-in emails (qa, rc, prod).** Locally the test opens magic links itself. Elsewhere a person does:

- Put an inbox you can read in `.env` (not committed), with `{any}` where each address differs:
  ```
  E2E_EMAIL=you+{any}@gmail.com
  ```
- Each person in the run gets their own address: `you+e2e-owner-<time>@gmail.com`, `you+e2e-guest-<time>@gmail.com`, … (the owner, the guests and the owner's other device).
- When a page reaches "Check your email", the terminal shows **ACTION Open the PastBook sign-in email sent to …** and the waiting page shows a banner with the address. Open that email's link on any device: the page carries on by itself, and the test continues.
- The test waits up to 10 minutes for each (`EMAIL_WAIT_MS` to change it); the whole run may take up to 90 minutes. `npm run test:headed <env>` lets you see the banners.
- In stage 14 two emails arrive at once: open both.

**Ordering (stages 10–13) runs only locally.** It uses book-api's internal checkout call with local secrets and MySQL, and on prod it would be a real order. On qa, rc and prod these stages show as "not run (local only)", and stage 14 runs on the book itself instead of the copy.

**On prod** the run creates real accounts (on your `E2E_EMAIL` addresses) and a real, unordered book.

## Notes

- **Magic link (local).** Locally the guest's (and in stage 7 the owner's) email never arrives (auth-user-api hands it to Customer.io). `lib/unlock-magic-link.js` unlocks the email's sign-in token in local DynamoDB, as opening the link does. It needs `~/code/micro/auth-user-api` and its `.env`.
- **"Page not found" on the guest link.** The launcher dev server sometimes loses the `/new/upload/...` route. Touch `launcher-frontend/src/pages/new/upload/[contributionId]/[checksum].js` (or restart the launcher) and run again.
- **Guest's name ("Carlos Ruiz").** After the email sign-in, the launcher saves the name typed on the Send step on the new account (`PUT /users/me`). contribution-api gives the batch that name when it's sent. If either step is missing, the bell and the review say "A friend".
- **Ordering needs book-api to reach contribution-api.** book-api closes the link through `CONTRIBUTIONS_API` in its `.env`. If that host doesn't resolve, the order is saved but the link stays open, and stages 10–11 fail (book-api's error log says `ENOTFOUND`). `http://contribution.pastbook.com.local:8079/api/v1` works with the usual hosts entries.
- `lib/order-book.js` reads `~/code/micro/book-api/.env` and `~/code/micro/contribution-api/.env`, and queries MySQL through the `pastbook_mysql` container.
- Settings (environments, photo folder, the photos, titles and expected counts) are in `lib/env.js`. `PHOTO_DIR`, `LAUNCHER_URL`, `MOMENTS_URL`, `E2E_EMAIL` and `EMAIL_WAIT_MS` can be overridden with environment variables or `.env`.

## Files

- `tests/story-contribution.spec.js`: the contribution test.
- `tests/remove-filtered.spec.js`: the remove-filtered test.
- `lib/jobs.js`: the jobs (`-j=<job>`) and where each one's report goes.
- `lib/filtered-photos.js`: makes the duplicate, low-resolution and undated photos.
- `lib/undated-photos.js`: undated copies of test photos for stage 15.
- `lib/checks.js`: `stage()` / `check()`. A failed check is recorded with a screenshot and the run continues. Checks marked `hard` stop the run, because the next steps can't work without them.
- `run.js`: picks the environment (`npm test <env>`), checks it answers, starts Playwright.
- `lib/summary-reporter.js`: writes `report/<env>/index.html`.
- `lib/env.js`: environments, email addresses, URLs and test data.
- `.env`: `E2E_EMAIL` (and any other overrides); not committed.
- `lib/order-book.js`: orders a book as checkout does; reads a contribution link's state.
- `lib/unlock-magic-link.js`: opens a magic link locally.
