// Copies of test photos with no date: the JPEG's EXIF/XMP (APP1) and
// Photoshop/IPTC (APP13) segments are removed, so neither the launcher nor
// stories-api can read a date, time or place from them. The names carry no
// date either.
const fs = require('fs');
const os = require('os');
const path = require('path');

function stripMetadata(jpeg) {
  if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8) throw new Error('not a JPEG');
  const parts = [jpeg.subarray(0, 2)];
  let i = 2;
  while (i + 4 <= jpeg.length) {
    if (jpeg[i] !== 0xff) throw new Error(`bad JPEG segment at ${i}`);
    const marker = jpeg[i + 1];
    // Start of scan: the rest is image data.
    if (marker === 0xda) break;
    const length = jpeg.readUInt16BE(i + 2);
    if (marker !== 0xe1 && marker !== 0xed) parts.push(jpeg.subarray(i, i + 2 + length));
    i += 2 + length;
  }
  parts.push(jpeg.subarray(i));
  return Buffer.concat(parts);
}

/** Writes undated copies of `sources` and returns their paths. */
function undatedCopies(sources, tag) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `e2e-undated-${tag}-`));
  return sources.map((source, i) => {
    const out = path.join(dir, `no-date-${tag}-${i + 1}.jpg`);
    fs.writeFileSync(out, stripMetadata(fs.readFileSync(source)));
    return out;
  });
}

module.exports = { undatedCopies, stripMetadata };
