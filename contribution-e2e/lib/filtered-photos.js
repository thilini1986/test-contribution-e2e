// Makes the special photos for tests/remove-filtered.spec.js out of the
// sample photos (macOS: uses sips to resize).
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

/** Drops a JPEG's APP1 blocks (EXIF, XMP), so the photo has no date. */
function withoutExif(buf) {
  const out = [buf.subarray(0, 2)];
  let i = 2;
  while (buf[i] === 0xff && buf[i + 1] !== 0xda) {
    const end = i + 2 + buf.readUInt16BE(i + 2);
    if (buf[i + 1] !== 0xe1) out.push(buf.subarray(i, end));
    i = end;
  }
  return Buffer.concat([...out, buf.subarray(i)]);
}

/**
 * @param {string} dir  where to write them
 * @param {{ duplicateOf: string, lowResFrom: string, undatedFrom: string }} sources
 */
function makePhotos(dir, { duplicateOf, lowResFrom, undatedFrom }) {
  fs.mkdirSync(dir, { recursive: true });
  const files = {
    duplicate: path.join(dir, 'e2e-duplicate.jpg'),
    lowRes: path.join(dir, 'e2e-low-res.jpg'),
    undated: path.join(dir, 'e2e-undated.jpg'),
  };
  fs.copyFileSync(duplicateOf, files.duplicate);
  // Longest side 300 px: below the 320 x 320 minimum for print.
  execFileSync('sips', ['-Z', '300', lowResFrom, '--out', files.lowRes], { stdio: 'ignore' });
  fs.writeFileSync(files.undated, withoutExif(fs.readFileSync(undatedFrom)));
  return files;
}

module.exports = { makePhotos };
