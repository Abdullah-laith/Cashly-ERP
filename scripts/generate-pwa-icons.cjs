/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS build script */
// Rebuilds every app icon from the logo sources in assets/brand. Run: node scripts/generate-pwa-icons.cjs
const fs = require('fs');
const sharp = require('sharp'); // ships with Next.js

const icon = 'assets/brand/cashly-icon.webp'; // rounded tile, transparent corners: browser tab, installed app
const fullBleed = 'assets/brand/cashly-full-bleed.webp'; // square, no corners: Android/iOS crop it themselves
const png = (source, size, out) => sharp(source).resize(size, size).png({ compressionLevel: 9 }).toFile(out);

// ICO that wraps one PNG image (supported by every current browser).
async function ico(source, size, out) {
  const image = await sharp(source).resize(size, size).png().toBuffer();
  const header = Buffer.alloc(22);
  header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(1, 4);
  header[6] = size; header[7] = size; header.writeUInt16LE(1, 10); header.writeUInt16LE(32, 12);
  header.writeUInt32LE(image.length, 14); header.writeUInt32LE(22, 18);
  fs.writeFileSync(out, Buffer.concat([header, image]));
}

(async () => {
  fs.mkdirSync('public/icons', { recursive: true });
  fs.mkdirSync('public/brand', { recursive: true });
  await Promise.all([
    png(icon, 192, 'public/icons/icon-192.png'),
    png(icon, 512, 'public/icons/icon-512.png'),
    png(fullBleed, 192, 'public/icons/maskable-192.png'),
    png(fullBleed, 512, 'public/icons/maskable-512.png'),
    png(fullBleed, 180, 'app/apple-icon.png'),
    png(icon, 128, 'public/brand/cashly-icon.png'),
    ico(icon, 48, 'app/favicon.ico'),
  ]);
  console.log('icons written');
})();
