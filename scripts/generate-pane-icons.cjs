// Requires sharp; macOS also exports ICNS through the system iconutil.
// The small SVG is the single source for every Pane app icon.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const sharp = require('sharp');

async function main() {
  const root = path.resolve(__dirname, '..');
  const mark = fs.readFileSync(path.join(root, 'client/public/pane-mark.svg'), 'utf8').trim();
  const icon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">
  <defs><linearGradient id="tile" x1="0" y1="0" x2="0" y2="1">
    <stop stop-color="#ffffff"/><stop offset="1" stop-color="#edf0f4"/>
  </linearGradient></defs>
  <rect x="64" y="64" width="896" height="896" rx="206" fill="url(#tile)" stroke="#d9dce2" stroke-width="2"/>
  ${mark.replace('<svg ', '<svg x="128" y="128" width="768" height="768" ')}
</svg>\n`;
  fs.writeFileSync(path.join(root, 'resources/icon.svg'), icon);
  fs.writeFileSync(path.join(root, 'client/public/favicon.svg'), mark.replace('>\n', '>\n  <style>@media (prefers-color-scheme: dark) { svg { color: #f5f6f8; } }</style>\n') + '\n');
  const render = size => sharp(Buffer.from(icon)).resize(size, size).png().toBuffer();
  fs.writeFileSync(path.join(root, 'resources/icon.png'), await render(1024));

  const sizes = [16, 32, 48, 64, 128, 256];
  const images = await Promise.all(sizes.map(render));
  const directory = Buffer.alloc(6 + sizes.length * 16);
  directory.writeUInt16LE(1, 2);
  directory.writeUInt16LE(sizes.length, 4);
  let offset = directory.length;
  images.forEach((png, i) => {
    const entry = 6 + i * 16;
    directory[entry] = directory[entry + 1] = sizes[i] % 256;
    directory.writeUInt16LE(1, entry + 4);
    directory.writeUInt16LE(32, entry + 6);
    directory.writeUInt32LE(png.length, entry + 8);
    directory.writeUInt32LE(offset, entry + 12);
    offset += png.length;
  });
  fs.writeFileSync(path.join(root, 'resources/icon.ico'), Buffer.concat([directory, ...images]));

  if (process.platform === 'darwin') {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-icons-'));
    try {
      const iconset = path.join(temp, 'Pane.iconset');
      fs.mkdirSync(iconset);
      for (const size of [16, 32, 128, 256, 512]) {
        fs.writeFileSync(path.join(iconset, `icon_${size}x${size}.png`), await render(size));
        fs.writeFileSync(path.join(iconset, `icon_${size}x${size}@2x.png`), await render(size * 2));
      }
      execFileSync('/usr/bin/iconutil', ['-c', 'icns', iconset, '-o', path.join(root, 'resources/icon.icns')]);
    } finally { fs.rmSync(temp, { recursive: true, force: true }); }
  }
  console.log('Generated Pane SVG, PNG, ICO, favicon, and macOS ICNS.');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
