// Pure routing/ownership regression. No browser, storage, model or network access.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const temporary = mkdtempSync(join(tmpdir(), 'tdag-attachment-target-'));
try {
  const entry = join(root, 'src/lib/attachment-open-target.ts');
  const nativeTs = process.env.ATTACHMENT_ROUTING_NATIVE_TS === '1'; // Optional Node 24 fallback for this handoff.
  const outfile = nativeTs ? entry : join(temporary, 'target.mjs');
  if (!nativeTs) {
    const { build } = await import('esbuild');
    await build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'silent' });
  }
  const { createAttachmentOpenTarget: create, resolveAttachmentOpenTarget: resolve } = await import(pathToFileURL(outfile).href);
  const file = (type = 'text/plain', extra = {}) => ({ id: 'same', name: 'note.txt', size: 4, content: 'text', type, ...extra });
  const own = { kind: 'node', ownerNodeId: 'a', originNodeId: 'a' };
  const target = (attachment = file(), source = own, mode = 'edit', projectId = 'p') => create({ projectId, source, attachment, mode });
  const env = (attachment = file(), extra = {}) => ({ projectId: 'p', switching: false, readOnly: false,
    hasNode: id => ['a', 'b'].includes(id), getNodeAttachment: () => attachment,
    getLandingAttachment: () => attachment, getSnapshotAttachment: () => attachment, ...extra });

  assert.equal(create({ projectId: 'p', source: own, attachment: undefined }), null);
  assert.equal(create({ projectId: 'p', source: own, attachment: file('', { id: '' }) }), null);
  assert.equal(create({ projectId: 'p', source: own, attachment: file() }).mode, 'read');
  const request = target();
  assert.deepEqual(Object.keys(request).sort(), ['attachmentId', 'mode', 'projectId', 'source']);
  assert.deepEqual(JSON.parse(JSON.stringify(request)), request);
  assert.equal(resolve(null, env()), null);
  console.log('PASS pending files and serializable identity-only targets');

  for (const type of ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/svg+xml', ' IMAGE/PNG ']) {
    const attachment = file(type);
    assert.equal(resolve(target(attachment), env(attachment)).surface, 'image-dialog', type);
  }
  for (const type of ['application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/x-ipynb+json', 'text/html', 'text/plain', 'text/markdown', 'text/javascript', 'application/octet-stream', '']) {
    const attachment = file(type, { name: 'looks-like.png', thumbnailUrl: 'data:image/png;base64,x', pageImages: ['x'] });
    assert.equal(resolve(target(attachment), env(attachment)).surface, 'right-details', type);
  }
  console.log('PASS MIME routes; filenames, PDF thumbnails and page images do not override them');

  const editable = resolve(request, env());
  assert.equal(editable.readOnly, false);
  assert.equal(editable.canSaveText, true);
  assert.equal(editable.draftKey, JSON.stringify(['p', 'a', 'same']));
  for (const [input, state] of [[target(file(), own, 'read'), env()], [request, env(file(), { readOnly: true })],
    [target(file(), { ...own, originNodeId: 'b' }), env()]]) {
    const result = resolve(input, state);
    assert.equal(result.readOnly, true); assert.equal(result.canSaveText, false); assert.equal(result.draftKey, null);
  }
  const extracting = file('image/png', { isExtracting: true });
  const busy = resolve(target(extracting), env(extracting));
  assert.equal(busy.surface, 'image-dialog'); assert.equal(busy.readOnly, false); assert.equal(busy.canSaveText, false);
  assert.equal(busy.attachment, extracting);
  console.log('PASS read/edit, inherited/viewer permissions and extraction guard without blocking reading');

  for (const extra of [{ switching: true }, { projectId: 'other' }, { projectId: null },
    { hasNode: id => id !== 'a' }, { getNodeAttachment: () => undefined }, { getNodeAttachment: () => file('', { id: 'wrong' }) }]) {
    assert.equal(resolve(request, env(file(), extra)), null);
  }
  assert.equal(resolve(target(file(), { ...own, originNodeId: 'b' }), env(file(), { hasNode: id => id !== 'b' })), null);
  const duplicateEnv = env(file(), { getNodeAttachment: (owner, id) => file('text/plain', { id, content: owner }) });
  const a = resolve(request, duplicateEnv);
  const b = resolve(target(file(), { kind: 'node', ownerNodeId: 'b', originNodeId: 'b' }), duplicateEnv);
  assert.equal(a.attachment.content, 'a'); assert.equal(b.attachment.content, 'b');
  assert.notEqual(a.draftKey, b.draftKey); assert.notEqual(a.identityKey, b.identityKey);
  console.log('PASS exact owner/attachment lookup, deletion, duplicate IDs and project invalidation');

  const never = () => { throw new Error('Wrong source resolver called'); };
  const landingTarget = target(file(), { kind: 'landing' }, 'edit', null);
  const landingEnv = env(file(), { projectId: null, hasNode: never, getNodeAttachment: never, getSnapshotAttachment: never });
  const landing = resolve(landingTarget, landingEnv);
  assert.equal(landing.draftKey, JSON.stringify([null, 'landing', 'same']));
  assert.equal(landing.readOnly, false);
  assert.equal(resolve(landingTarget, { ...landingEnv, getLandingAttachment: () => undefined }), null);
  assert.equal(resolve(landingTarget, { ...landingEnv, projectId: 'p' }), null);
  const snapshotSource = { kind: 'snapshot', snapshotKey: 'h1', ownerNodeId: 'gone', originNodeId: 'gone' };
  const snapshotTarget = target(file(), snapshotSource);
  const snapshotEnv = env(file(), { hasNode: never, getNodeAttachment: never, getLandingAttachment: never,
    getSnapshotAttachment: (key, owner, id) => key === 'h1' && owner === 'gone' ? file('text/plain', { id, content: 'history' }) : undefined });
  const history = resolve(snapshotTarget, snapshotEnv);
  assert.equal(history.attachment.content, 'history'); assert.equal(history.readOnly, true); assert.equal(history.draftKey, null);
  assert.equal(resolve(target(file(), { ...snapshotSource, snapshotKey: 'h2' }), snapshotEnv), null);
  assert.equal(resolve(snapshotTarget, { ...snapshotEnv, getSnapshotAttachment: () => undefined }), null);
  assert.notEqual(history.identityKey, resolve(target(file(), { ...snapshotSource, snapshotKey: 'h2' }), env()).identityKey);
  console.log('PASS node-free landing and historical snapshots without live-node fallback');

  // Empty text must not change the key used by the existing session-draft hooks.
  const emptied = resolve(request, env(file('text/plain', { content: '', extractedText: '', editedText: '' })));
  assert.equal(emptied.draftKey, editable.draftKey);
  assert.equal(emptied.identityKey, editable.identityKey);
  assert.notEqual(resolve(target(file(), own, 'read'), env()).identityKey, editable.identityKey);
  // Re-resolving before save catches state changes after the view was opened.
  assert.equal(resolve(request, env(file(), { readOnly: true })).canSaveText, false);
  assert.equal(resolve(request, env(file(), { switching: true })), null);
  assert.equal(resolve(request, env(file(), { getNodeAttachment: () => undefined })), null);
  console.log('PASS legacy empty-draft identity and re-resolution before saving');
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
