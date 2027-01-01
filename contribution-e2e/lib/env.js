// Environments, URLs and test data.
//   E2E_ENV = local | qa | rc | prod   (run.js sets it: npm test qa)
// Only local can open magic links by itself (lib/unlock-magic-link.js) and
// order a book (lib/order-book.js). Elsewhere a person opens the sign-in
// emails, sent to E2E_EMAIL with {any} replaced (set it in .env), and the
// ordering stages (10-13) don't run.
const fs = require('fs');
const os = require('os');
const path = require('path');

// .env in this folder (KEY=value lines); real environment variables win.
const dotenv = path.join(__dirname, '..', '.env');
if (fs.existsSync(dotenv)) {
  for (const line of fs.readFileSync(dotenv, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const ENVS = {
  local: {
    moments: 'https://moments.pastbook.com.local',
    launcher: 'https://moments.pastbook.com.local:3014/new/book',
    local: true,
  },
  qa: { moments: 'https://moments.qa.testing.pastbook.com', vpn: true },
  rc: { moments: 'https://moments.rc.testing.pastbook.com', vpn: true },
  prod: { moments: 'https://moments.pastbook.com', vpn: false },
};

const ENV = process.env.E2E_ENV || 'local';
if (!ENVS[ENV]) throw new Error(`Unknown environment "${ENV}". Use one of: ${Object.keys(ENVS).join(', ')}`);
const target = ENVS[ENV];
const MOMENTS_URL = process.env.MOMENTS_URL || target.moments;
const LAUNCHER_URL = process.env.LAUNCHER_URL || target.launcher || `${MOMENTS_URL}/new/book`;
const momentsHost = new URL(MOMENTS_URL).hostname.replace(/\./g, '\\.');

const stamp = Date.now();
/**
 * A new address for each run and person. Locally @example.com (the test opens
 * the magic link itself); elsewhere E2E_EMAIL with {any} replaced, so the
 * sign-in emails reach an inbox someone can open.
 */
function email(tag) {
  if (target.local) return `e2e.${tag}.${stamp}@example.com`;
  const template = process.env.E2E_EMAIL;
  if (!template || !template.includes('{any}') || !template.includes('@')) {
    throw new Error(`Set E2E_EMAIL in ${dotenv} to an inbox you can open, with {any} in it (e.g. you+{any}@gmail.com): ${ENV} sends real sign-in emails.`);
  }
  return template.replace('{any}', `e2e-${tag}-${stamp}`);
}

const PHOTO_DIR = process.env.PHOTO_DIR || path.join(os.homedir(), 'Documents/images/Spain');
const photo = (name) => path.join(PHOTO_DIR, name);

module.exports = {
  ENV,
  ENVS,
  IS_LOCAL: !!target.local,
  NEEDS_VPN: !!target.vpn,
  // Opening a magic link: the test does it locally; elsewhere a person does.
  CAN_UNLOCK: !!target.local,
  // Ordering a book through book-api's internal checkout call: local only
  // (it needs local secrets and MySQL, and on prod it would be a real order).
  CAN_ORDER: !!target.local,
  // The duplicate filter runs on AWS and can't open local image URLs, so
  // locally duplicates always stay in the book.
  CAN_FILTER_DUPLICATES: !target.local,
  EMAIL_WAIT_MS: Number(process.env.EMAIL_WAIT_MS || 10 * 60 * 1000),
  stamp,
  email,
  LAUNCHER_URL,
  MOMENTS_URL,
  PHOTO_DIR,
  UPLOAD_LINK_RE: new RegExp(`^https://${momentsHost}(:\\d+)?/new/upload/[0-9a-f-]{36}/[0-9a-f]{32}$`),

  // Owner: 2 photos on Sep 20 and 20 on Sep 22 (the launcher needs at least 20).
  OWNER_PHOTOS: [
    'IMG20260920181445.jpg', 'IMG20260920191719.jpg',
    'IMG20260922100209.jpg', 'IMG20260922102415.jpg', 'IMG20260922102538.jpg', 'IMG20260922102540.jpg',
    'IMG20260922105349.jpg', 'IMG20260922105416.jpg', 'IMG20260922110530.jpg', 'IMG20260922110532.jpg',
    'IMG20260922111044.jpg', 'IMG20260922112126.jpg', 'IMG20260922112208.jpg', 'IMG20260922112219.jpg',
    'IMG20260922112221.jpg', 'IMG20260922112224.jpg', 'IMG20260922112227.jpg', 'IMG20260922112231.jpg',
    'IMG20260922112236.jpg', 'IMG20260922112239.jpg', 'IMG20260922112241.jpg', 'IMG20260922112352.jpg',
  ].map(photo),
  // Guest: 3 more on Sep 22 (should merge into the owner's Sep 22 chapter)
  // and 3 on Sep 25 (a day the owner doesn't have: a new chapter).
  GUEST_PHOTOS: [
    'IMG20260922121750.jpg', 'IMG20260922124206.jpg', 'IMG20260922124210.jpg',
    'IMG20260925100830.jpg', 'IMG20260925101255.jpg', 'IMG20260925111701.jpg',
  ].map(photo),

  BOOK_TITLE: 'E2E Spain Trip',
  OWNER_CHAPTERS: [
    { date: '2026-09-20', label: 'SEPTEMBER 20, 2026', photos: 2, title: 'Arrival in Barcelona', story: 'Our first evening in the Gothic Quarter.', caption: 'Sunset from the hotel roof' },
    { date: '2026-09-22', label: 'SEPTEMBER 22, 2026', photos: 20, title: 'Park Güell morning', story: 'Mosaics, lizards and too many stairs.' },
  ],
  GUEST: {
    firstName: 'Carlos',
    lastName: 'Ruiz',
    // The Sep 25 chapter the guest names
    chapter: { date: '2026-09-25', label: 'SEPTEMBER 25, 2026', photos: 3, title: 'Beach day in Sitges', story: 'Carlos found the best paella place.', caption: 'Paella for four' },
    mergedPhotos: 3, // Sep 22 photos that belong in "Park Güell morning"
  },

  // The owner's other device (a phone): 2 more on Sep 20 (should merge into
  // "Arrival in Barcelona") and 3 on Sep 26 (a day the book doesn't have yet).
  DEVICE_PHOTOS: [
    'IMG20260920200733.jpg', 'IMG20260920200738.jpg',
    'IMG20260926100628.jpg', 'IMG20260926100630.jpg', 'IMG20260926100632.jpg',
  ].map(photo),
  DEVICE: {
    mergedPhotos: 2, // Sep 20 photos that belong in "Arrival in Barcelona"
    chapter: { date: '2026-09-26', label: 'SEPTEMBER 26, 2026', photos: 3 },
  },

  // A second guest, after the book is ordered and copied: 2 photos on Sep 27
  // (a new chapter in the copy).
  COPY_GUEST_PHOTOS: ['IMG20260927083500.jpg', 'IMG20260927083502.jpg'].map(photo),
  COPY_GUEST: {
    firstName: 'Ana',
    lastName: 'Lopez',
    chapter: { date: '2026-09-27', label: 'SEPTEMBER 27, 2026', photos: 2 },
  },

  // Two guests at the same time, on the copy: each brings 2 photos from a day
  // the book doesn't have (Sep 21 and Sep 23: new chapters between the others).
  PARALLEL_GUESTS: [
    {
      firstName: 'Lucia', lastName: 'Gomez', key: 'guest3',
      photos: ['IMG20260921101244.jpg', 'IMG20260921101246.jpg'].map(photo),
      chapter: { date: '2026-09-21', label: 'SEPTEMBER 21, 2026', photos: 2 },
    },
    {
      firstName: 'Marco', lastName: 'Rossi', key: 'guest4',
      photos: ['IMG20260923104155.jpg', 'IMG20260923104202.jpg'].map(photo),
      chapter: { date: '2026-09-23', label: 'SEPTEMBER 23, 2026', photos: 2 },
    },
  ],

  // A guest who arranges their own chapters (the MO-11019 bug reports):
  //  - one chapter with photos from two days: 2 on Sep 24 and 2 on Sep 26 in
  //    the evening (too far from the book's Sep 26 morning chapter to merge);
  //  - a new chapter with a date and title for 2 photos that have no date.
  CHAPTER_GUEST: {
    firstName: 'Mia', lastName: 'Chen', key: 'guest5',
    dayOne: ['IMG20260924120843.jpg', 'IMG20260924120845.jpg'].map(photo),
    dayTwo: ['IMG20260926200027.jpg', 'IMG20260926200034.jpg'].map(photo),
    // Copied without their dates (lib/undated-photos.js).
    undatedFrom: ['IMG20260924131601.jpg', 'IMG20260924131607.jpg'].map(photo),
    multiDay: { title: 'Markets and museums', date: '2026-09-24', dayTwo: '2026-09-26', label: 'SEPTEMBER 24, 2026', photos: 4 },
    undated: { title: 'Coffee stop', date: '2026-10-03', label: 'OCTOBER 03, 2026', photos: 2 },
  },

  AUTOSAVE_WAIT_MS: 6500,
  ORDER_SCRIPT: path.join(__dirname, 'order-book.js'), // launcher autosave is 5 s after the last edit
  UNLOCK_SCRIPT: path.join(__dirname, 'unlock-magic-link.js'),
};
