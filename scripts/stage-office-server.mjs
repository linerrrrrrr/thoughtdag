// Assemble the offline extension without installing or contacting a local
// Docker daemon. Usage: node scripts/stage-office-server.mjs [amd64|arm64|all]
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { lstat, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { image, offlineManifest } from '../runtime/office-image.mjs';

const directory = path.resolve('node_modules/.cache/thoughtdag-office/office-server');
const arch = process.argv[2] ?? (process.arch === 'arm64' ? 'arm64' : 'amd64');
if (!['amd64', 'arm64', 'all'].includes(arch)) throw Error('Expected amd64, arm64 or all');
const registry = 'https://registry-1.docker.io/v2/' + image.repository;
const accept = 'application/vnd.oci.image.manifest.v1+json, application/vnd.oci.image.index.v1+json';
let token, expires;
async function request(route) {
  if (!token || expires < Date.now()) {
    const auth = await fetch('https://auth.docker.io/token?service=registry.docker.io&scope=repository:' + image.repository + ':pull',
      { signal: AbortSignal.timeout(30000) });
    if (!auth.ok) throw Error('Registry authorization failed: ' + auth.status);
    const data = await auth.json();
    token = data.token;
    expires = Date.now() + (data.expires_in - 30) * 1000;
  }
  const response = await fetch(registry + route, { signal: AbortSignal.timeout(900000), headers: { accept, authorization: 'Bearer ' + token } });
  if (response.status === 401) token = undefined;
  if (!response.ok) throw Error('Registry request failed: ' + response.status);
  return response;
}
async function retry(action) {
  for (let i = 0; ; i++) {
    try { return await action(); }
    catch (error) {
      if (i === 4) throw error;
      console.warn('Download retry', i + 1, error.message, error.cause?.code ?? '');
      await wait(1000 * 2 ** i);
    }
  }
}
async function manifest(digest) {
  return retry(async () => {
    const bytes = Buffer.from(await (await request('/manifests/' + digest)).arrayBuffer());
    if ('sha256:' + createHash('sha256').update(bytes).digest('hex') !== digest) throw Error('Manifest digest mismatch');
    return bytes;
  });
}

async function matches(file, blob) {
  const stat = await lstat(file).catch(() => undefined);
  if (!stat?.isFile() || stat.size !== blob.size) return false;
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return 'sha256:' + hash.digest('hex') === blob.digest;
}
async function download(folder, blob) {
  const file = path.join(folder, blob.digest.slice(7));
  if (await matches(file, blob)) return;
  await retry(async () => {
    const part = file + '.' + process.pid + '.part';
    try {
      const response = await request('/blobs/' + blob.digest);
      await pipeline(response.body, createWriteStream(part, { flags: 'wx' }));
      if (!await matches(part, blob)) throw Error('Layer digest mismatch');
      await rename(part, file);
      console.log('Verified', blob.digest, blob.size);
    } finally { await rm(part, { force: true }); }
  });
}

const index = JSON.parse(await manifest(image.index));
for (const architecture of arch === 'all' ? ['amd64', 'arm64'] : [arch]) {
  const source = index.manifests.find(item => item.platform.os === 'linux' && item.platform.architecture === architecture);
  if (source?.digest !== image[architecture].manifest) throw Error('Platform digest mismatch');
  const folder = path.join(directory, architecture);
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, 'manifest.json'), await manifest(source.digest));
  const { config, layers } = await offlineManifest(directory, architecture);
  const queue = [config, ...layers];
  await Promise.all(Array.from({ length: 3 }, async () => {
    while (queue.length) await download(folder, queue.shift());
  }));
  console.log('Verified offline extension', image.version, architecture, folder);
}
