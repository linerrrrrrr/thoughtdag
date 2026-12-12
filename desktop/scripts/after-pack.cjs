// electron-builder unconditionally strips node_modules out of
// extraResources copies (hardcoded, filter patterns can't override it),
// which shipped v0.3.0 with a payload that couldn't import express.
// This hook runs after packing and BEFORE signing, so the modules it
// copies in are covered by the signature and the notarization seal.
const { cpSync, mkdirSync, readFileSync, createReadStream } = require('node:fs');
const path = require('node:path');

module.exports = async function afterPack(context) {
  const resources =
    context.electronPlatformName === 'darwin'
      ? path.join(
          context.appOutDir,
          `${context.packager.appInfo.productFilename}.app`,
          'Contents',
          'Resources',
        )
      : path.join(context.appOutDir, 'resources');
  cpSync(
    path.join(__dirname, '..', 'payload', 'node_modules'),
    path.join(resources, 'payload', 'node_modules'),
    { recursive: true },
  );
  console.log('afterPack: payload node_modules restored into', resources);
  const runtime = context.packager.config.extraMetadata?.documentRuntime;
  const native = runtime === 'native-evaluation';
  if (runtime === 'wasm-evaluation' || native) {
    const { readCatalog, digest } = await import('../../runtime/embedded-office.mjs');
    const source = path.resolve(__dirname, '../../node_modules/.cache/thoughtdag-office', native ? 'native' : 'engine');
    const destination = path.join(resources, 'payload', native ? 'native-office' : 'office');
    const catalog = native ? await (await import('../../runtime/native-office.mjs')).readNativeCatalog(source) : await readCatalog(source);
    for (const [name, expected] of catalog) {
      const file = path.join(destination, name);
      mkdirSync(path.dirname(file), { recursive: true });
      cpSync(path.join(source, name), file);
      if (digest(readFileSync(file)) !== expected) throw new Error('Invalid document engine file: ' + name);
    }
    cpSync(path.join(source, 'catalog.json'), path.join(destination, 'catalog.json'));
    console.log('afterPack: verified local evaluation engine', catalog.size);
    if (native && process.env.THOUGHTDAG_BUNDLE_OFFICE_SERVER === '1') {
      const extension = path.resolve(__dirname, '../../node_modules/.cache/thoughtdag-office/office-server');
      const { offlineManifest } = await import('../../runtime/office-image.mjs');
      const { createHash } = require('node:crypto');
      const { config, layers } = await offlineManifest(extension, 'amd64');
      const dir = path.join(resources, 'payload', 'office-server');
      const copy = name => cpSync(path.join(extension, 'amd64', name), path.join(dir, 'amd64', name));
      mkdirSync(path.join(dir, 'amd64'), { recursive: true });
      copy('manifest.json');
      await offlineManifest(dir, 'amd64');
      for (const blob of [config, ...layers]) {
        const name = blob.digest.slice(7);
        copy(name);
        const hash = createHash('sha256');
        for await (const chunk of createReadStream(path.join(dir, 'amd64', name))) hash.update(chunk);
        if (hash.digest('hex') !== name) throw new Error('Invalid document server layer: ' + name);
      }
      console.log('afterPack: verified offline document server manifest, config and layers', layers.length);
    }
  }
};
