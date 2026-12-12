import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { lstat, readFile } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';

// Docker Hub's OCI index for onlyoffice/documentserver:10.0.0.1. Each child
// manifest pins the image config and every compressed layer, not a mutable tag.
export const image = {
  version: '10.0.0.1', repository: 'onlyoffice/documentserver',
  index: 'sha256:ca17889f10b11141cc6441836aebdd2835cf3e1b49681b2fd6e155c94b7850b3',
  amd64: { manifest: 'sha256:bff1a9fd46f2b79ada776fd0447c3fccf66cbf44c1996ec9316efa8ac4ee3fd5',
    config: 'sha256:82ba611d7112e642a06c900d6a6ba652f852a21db90ba6524516ed85ebdf655d' },
  arm64: { manifest: 'sha256:22fc0082188a4785f0b66a47d7d8bbc84af1031837e45f8e951c777aaf957c6b',
    config: 'sha256:9d8b42d0e7a4564c63e156a3a68bc7083cdb4e8a9fd35e71a759342b60a6c140' },
};
const invalid = () => Object.assign(new Error('Invalid office image'), { code: 'invalid_offline_package' });
const hash = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const filename = digest => 'blobs/sha256/' + digest.slice(7);

export async function offlineManifest(directory, architecture) {
  const file = path.join(directory, architecture, 'manifest.json');
  const stat = await lstat(file);
  if (!stat.isFile() || stat.size > 16384) throw invalid();
  const bytes = await readFile(file);
  if (hash(bytes) !== image[architecture].manifest) throw invalid();
  const { config, layers } = JSON.parse(bytes);
  if (config.digest !== image[architecture].config) throw invalid();
  return { bytes, config, layers };
}

export async function offlineAvailable(directory, architecture) {
  try {
    const { config, layers } = await offlineManifest(directory, architecture);
    for (const blob of [config, ...layers]) {
      const info = await lstat(path.join(directory, architecture, blob.digest.slice(7)));
      if (!info.isFile() || info.size !== blob.size) return false;
    }
    return true;
  } catch { return false; }
}

// Construct the import archive ourselves. Never load an arbitrary supplied
// tar, layer list or tag that might overwrite an existing user's image.
function header(name, size) {
  const block = Buffer.alloc(512);
  block.write(name);
  block.write('0000644\0', 100);
  block.write('0000000\0', 108);
  block.write('0000000\0', 116);
  block.write(size.toString(8).padStart(11, '0') + '\0', 124);
  block.write('00000000000\0', 136);
  block.write('        0', 148);
  block.write('ustar\0' + '00', 257);
  const sum = block.reduce((total, byte) => total + byte, 0);
  block.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  return block;
}

async function* archive(directory, architecture) {
  const { bytes, config, layers } = await offlineManifest(directory, architecture);
  const manifest = image[architecture].manifest;
  const index = { schemaVersion: 2, mediaType: 'application/vnd.oci.image.index.v1+json', manifests: [{
    mediaType: 'application/vnd.oci.image.manifest.v1+json', digest: manifest, size: bytes.length, platform: { os: 'linux', architecture },
  }] };
  const classic = [{ Config: filename(config.digest), RepoTags: [], Layers: layers.map(blob => filename(blob.digest)) }];
  const padding = size => Buffer.alloc((512 - size % 512) % 512);
  for (const [name, data] of [
    ['oci-layout', Buffer.from('{"imageLayoutVersion":"1.0.0"}')],
    ['index.json', Buffer.from(JSON.stringify(index))], ['manifest.json', Buffer.from(JSON.stringify(classic))],
    [filename(manifest), bytes],
  ]) {
    yield header(name, data.length);
    yield data;
    yield padding(data.length);
  }
  for (const blob of [config, ...layers]) {
    const source = path.join(directory, architecture, blob.digest.slice(7));
    const stat = await lstat(source);
    if (!stat.isFile() || stat.size !== blob.size) throw invalid();
    yield header(filename(blob.digest), blob.size);
    const digest = createHash('sha256');
    let total = 0;
    for await (const chunk of createReadStream(source)) {
      total += chunk.length;
      if (total > blob.size) throw invalid();
      digest.update(chunk);
      yield chunk;
    }
    if (total !== blob.size || 'sha256:' + digest.digest('hex') !== blob.digest) throw invalid();
    yield padding(blob.size);
  }
  yield Buffer.alloc(1024);
}

export async function prepareOfflineImage(directory, architecture, target) {
  if (!['amd64', 'arm64'].includes(architecture)) throw invalid();
  await pipeline(archive(directory, architecture), createWriteStream(target, { flags: 'wx', mode: 0o600 }));
}
