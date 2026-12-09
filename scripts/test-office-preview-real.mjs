// Requires a real DocumentServer. This exercises the production converter
// bridge without a browser; it never replaces conversion with a transport fake.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';
import { createOnlyOfficeHost } from '../runtime/onlyoffice-service.mjs';
import { createOfficeInteractionFixture } from './fixtures/office-document-fixture.mjs';

const documentServer = process.env.ONLYOFFICE_TEST_URL;
const callbackBase = process.env.ONLYOFFICE_TEST_CALLBACK_BASE_URL;
const secret = process.env.ONLYOFFICE_TEST_JWT_SECRET;
assert.ok(documentServer, 'Set ONLYOFFICE_TEST_URL to a running real DocumentServer.');
assert.ok(callbackBase, 'Set ONLYOFFICE_TEST_CALLBACK_BASE_URL to the callback listener address reachable by that DocumentServer.');
assert.ok(secret && secret.length >= 32, 'ONLYOFFICE_TEST_JWT_SECRET must match the real DocumentServer secret (at least 32 characters).');
const callbackUrl = new URL(callbackBase);
const output = path.resolve(process.env.OFFICE_PREVIEW_REAL_OUTPUT ?? 'local-tests/office-document-preview-real/result.json');
await mkdir(path.dirname(output), { recursive: true });
const dataRoot = await mkdtemp(path.join(path.dirname(output), 'private-preview-storage-'));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const report = { engine: 'real ONLYOFFICE DocumentServer conversion API', documentServer: new URL(documentServer).origin,
  checks: [], pages: 0, converterRequests: 0, saveCommands: 0, errors: [] };
const check = message => { report.checks.push(message); console.log('PASS', message); };
const requests = [];
const host = createOnlyOfficeHost({ dataRoot, previewTimeoutMs: 100_000, env: {
  ONLYOFFICE_URL: documentServer,
  ONLYOFFICE_INTERNAL_URL: process.env.ONLYOFFICE_TEST_INTERNAL_URL || documentServer,
  ONLYOFFICE_CALLBACK_BASE_URL: callbackBase,
  ONLYOFFICE_CALLBACK_HOST: process.env.ONLYOFFICE_TEST_CALLBACK_HOST || '0.0.0.0',
  ONLYOFFICE_CALLBACK_PORT: process.env.ONLYOFFICE_TEST_CALLBACK_PORT || callbackUrl.port || '3002',
  ONLYOFFICE_JWT_SECRET: secret,
}, fetchImpl: (input, init) => {
  const url = new URL(input);
  if (url.pathname.endsWith('/converter')) report.converterRequests++;
  if (url.pathname.endsWith('/command')) report.saveCommands++;
  return fetch(input, init);
} });
const control = createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  requests.push({ method: req.method, path: url.pathname });
  void host.handle(req, res);
});
let listening = false;
try {
  await host.start();
  await new Promise((resolve, reject) => {
    control.once('error', reject);
    control.listen(0, '127.0.0.1', resolve);
  });
  listening = true;
  const origin = `http://127.0.0.1:${control.address().port}`;
  const request = (route, { body, token } = {}) => fetch(`${origin}/api/office${route}`, {
    method: body === undefined ? 'GET' : 'POST', signal: AbortSignal.timeout(125_000),
    headers: { 'x-thoughtdag-office': '1', origin,
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const health = await (await request('/health')).json();
  assert.deepEqual(health, { configured: true, available: true }, `The real document service must be available: ${JSON.stringify(health)}`);
  check('The configured real DocumentServer and callback listener are available');

  const zip = await JSZip.loadAsync(await createOfficeInteractionFixture());
  const xml = (await zip.file('word/document.xml').async('string')).replace(
    '<w:r><w:t>INTERACTION document fixture.',
    '<w:r><w:rPr><w:highlight w:val="yellow"/></w:rPr><w:t>INTERACTION document fixture.',
  );
  assert.match(xml, /<w:highlight w:val="yellow"\/>/);
  assert.match(xml, /<m:f>/);
  assert.match(xml, /<w:tbl>/);
  zip.file('word/document.xml', xml);
  const source = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  const revision = digest(source);
  const created = await request('/sessions', { body: { mode: 'view', previewOnly: true, lang: 'en',
    scope: { namespace: 'office-preview-real', projectId: 'conversion', nodeId: 'document', attachmentId: 'styled-fixture' },
    name: 'Styled.docx', content: source.toString('base64') } });
  assert.equal(created.status, 200);
  const session = await created.json();
  assert.equal(session.baseRevision, revision);
  const route = suffix => `/sessions/${session.id}/${suffix}`;
  const canonicalFile = path.join(dataRoot, 'office-sessions', session.id, `${revision}.docx`);
  assert.deepEqual(await readFile(canonicalFile), source);
  const before = await (await request(route('status'), { token: session.clientToken })).json();
  check('The anonymous fixture contains a native fraction, tables and yellow character highlighting');

  const response = await request(route(`preview?revision=${revision}`), { token: session.clientToken });
  assert.equal(response.status, 200, `The real conversion endpoint returned HTTP ${response.status}`);
  assert.equal(response.headers.get('content-type'), 'application/pdf');
  assert.equal(response.headers.get('x-document-revision'), revision);
  assert.match(response.headers.get('cache-control'), /no-store/);
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.equal(bytes.subarray(0, 5).toString('ascii'), '%PDF-');
  assert.ok(bytes.length > 1000, 'A parsed, rendered PDF must contain more than a file signature');
  const pdf = await PDFDocument.load(bytes);
  report.pages = pdf.getPageCount();
  assert.ok(report.pages > 0);
  for (const page of pdf.getPages()) {
    const { width, height } = page.getSize();
    assert.ok(Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0);
  }
  assert.ok(report.converterRequests > 0, 'The fixture must actually call the real conversion service');
  check('The production preview bridge returns a parseable paginated PDF for the exact DOCX revision');

  const conversions = report.converterRequests;
  const again = await request(route(`preview?revision=${revision}`), { token: session.clientToken });
  assert.equal(again.status, 200);
  assert.deepEqual(Buffer.from(await again.arrayBuffer()), bytes);
  assert.equal(report.converterRequests, conversions, 'A repeated immutable revision must use the retained PDF');
  const after = await (await request(route('status'), { token: session.clientToken })).json();
  assert.deepEqual(after, before);
  const snapshot = await (await request(route(`document?revision=${revision}&purpose=reading`), { token: session.clientToken })).json();
  assert.equal(snapshot.baseRevision, revision);
  assert.equal(snapshot.draftRevision, revision);
  assert.deepEqual(Buffer.from(snapshot.content, 'base64'), source);
  assert.deepEqual(await readFile(canonicalFile), source);
  const metadata = JSON.parse(await readFile(path.join(dataRoot, 'office-sessions', session.id, 'session.json'), 'utf8'));
  assert.equal(metadata.revisions[revision].issued, false, 'Reading a projection never grants canonical acknowledgement authority');
  assert.equal(metadata.explicitSaveRevision, undefined);
  assert.equal(report.saveCommands, 0);
  assert.ok(!requests.some(request => /\/(?:ack|save)$/.test(request.path)));
  check('Conversion and cached reads preserve source bytes, session revisions and explicit-save authority');

  await writeFile(path.join(path.dirname(output), 'source.docx'), source);
  await writeFile(path.join(path.dirname(output), 'preview.pdf'), bytes);
  report.sourceRevision = revision;
  report.previewDigest = digest(bytes);
} catch (error) {
  report.errors.push(error instanceof Error ? error.message : String(error));
  throw error;
} finally {
  await writeFile(output, JSON.stringify(report, null, 2));
  if (listening) {
    const closed = new Promise(resolve => control.close(resolve));
    control.closeAllConnections();
    await closed;
  }
  await host.close();
  await rm(dataRoot, { recursive: true, force: true });
}
