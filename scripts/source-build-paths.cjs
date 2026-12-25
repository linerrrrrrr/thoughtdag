const path = require('node:path');
const { createHash } = require('node:crypto');

function desktopWebDir(root, env = process.env) {
  // A second Electron profile can use a different storage mode or API endpoint.
  const settings = Object.keys(env).filter(key => key === 'THOUGHTDAG_DISK_STORAGE' || key.startsWith('VITE_'))
    .sort().map(key => [key, env[key]]);
  // Isolate new builds from chunks still needed by existing pre-migration windows.
  const flavor = createHash('sha256').update(JSON.stringify(['office-only', settings])).digest('hex').slice(0, 20);
  return path.join(root, 'node_modules', '.cache', 'thoughtdag-source-build', 'desktop', flavor, 'dist');
}

// Keep the matching CLI bundle outside the served directory. Packaging and
// other profiles may replace desktop/why.mjs after this window starts.
function desktopWhyFile(root, env = process.env) {
  return path.join(path.dirname(desktopWebDir(root, env)), 'why.mjs');
}

module.exports = { desktopWebDir, desktopWhyFile };
