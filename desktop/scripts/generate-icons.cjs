// Rebuild or verify each product mark from the browser's source SVG.
const { readFile, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { initWasm, Resvg } = require('@resvg/resvg-wasm');

// An ICO directory points into the concatenated PNG frames. Windows encodes
// the 256px dimension as zero in the one-byte width and height fields.
function windowsIcon(frames) {
  const directory = Buffer.alloc(6 + frames.size * 16);
  directory.writeUInt16LE(1, 2);
  directory.writeUInt16LE(frames.size, 4);
  let entry = 6;
  let offset = directory.length;
  for (const [size, png] of frames) {
    directory[entry] = directory[entry + 1] = size === 256 ? 0 : size;
    directory.writeUInt16LE(1, entry + 4);
    directory.writeUInt16LE(32, entry + 6);
    directory.writeUInt32LE(png.length, entry + 8);
    directory.writeUInt32LE(offset, entry + 12);
    entry += 16;
    offset += png.length;
  }
  return Buffer.concat([directory, ...frames.values()]);
}

async function generateIcons() {
  const root = path.resolve(__dirname, '../..');
  const svg = await readFile(path.join(root, 'public/favicon.svg'));
  await initWasm(await readFile(require.resolve('@resvg/resvg-wasm/index_bg.wasm')));
  function png(size) {
    const renderer = new Resvg(svg, { fitTo: { mode: 'width', value: size } });
    const image = renderer.render();
    const bytes = Buffer.from(image.asPng());
    image.free();
    renderer.free();
    return bytes;
  }
  const frames = new Map([16, 20, 24, 32, 40, 48, 64, 128, 256].map(size => [size, png(size)]));
  const assets = {
    'public/favicon.ico': windowsIcon(frames),
    'runtime/design-system/app-icon.png': png(512),
    'desktop/tray.png': frames.get(32),
    'desktop/tray@2x.png': frames.get(64),
    'public/logo-social.png': png(1024),
    'website/assets/favicon.svg': svg,
    'docs/public/favicon.svg': svg,
    'docs/public/thoughtdag-mark.svg': svg,
    'public/logo-social.svg': svg,
    'video/public/logo.svg': svg,
  };
  const check = process.argv.includes('--check');
  const stale = [];
  for (const [name, bytes] of Object.entries(assets)) {
    const target = path.join(root, name);
    if (check) {
      const existing = await readFile(target).catch(error => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (!existing?.equals(bytes)) stale.push(name);
    } else {
      await writeFile(target, bytes);
    }
  }
  if (stale.length) throw new Error('Run npm --prefix desktop run icons to update: ' + stale.join(', '));
  console.log(`${check ? 'Verified' : 'Generated'} ${Object.keys(assets).length} icons from public/favicon.svg`);
}

generateIcons().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
