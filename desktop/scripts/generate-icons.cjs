// Rebuild browser, documentation and desktop icons from the application's SVG.
const { copyFile, mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { runIconsTool } = require('app-builder-lib/out/toolsets/icons');

async function generateIcons() {
  const desktop = path.resolve(__dirname, '..');
  const root = path.dirname(desktop);
  const inputFile = path.join(root, 'public', 'favicon.svg');
  const outDir = await mkdtemp(path.join(tmpdir(), 'thoughtdag-icons-'));
  try {
    await runIconsTool({ inputFile, outDir, outputFormat: 'ico' });
    await runIconsTool({ inputFile, outDir, outputFormat: 'set' });
    for (const [source, target] of [
      ['icon.ico', path.join(root, 'public', 'favicon.ico')],
      ['512x512.png', path.join(root, 'runtime', 'design-system', 'app-icon.png')],
      ['32x32.png', path.join(desktop, 'tray.png')],
      ['64x64.png', path.join(desktop, 'tray@2x.png')],
    ]) {
      await copyFile(path.join(outDir, source), target);
    }
    for (const target of [
      'website/assets/favicon.svg',
      'docs/public/favicon.svg',
      'docs/public/thoughtdag-mark.svg',
      'public/logo-social.svg',
      'video/public/logo.svg',
    ]) {
      await copyFile(inputFile, path.join(root, target));
    }
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
}

generateIcons().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
