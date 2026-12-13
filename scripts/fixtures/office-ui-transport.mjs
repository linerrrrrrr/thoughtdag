// A deterministic DocsAPI transport for canvas and window tests on machines
// without the native binaries. Real conversion and typing have separate tests.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { PDFDocument } from 'pdf-lib';

const apiUrl = 'https://document-service.test/web-apps/apps/api/documents/api.js';
const revision = content => createHash('sha256').update(Buffer.from(content, 'base64')).digest('hex');

function installTestApi() {
  window.DocsAPI = { DocEditor: function (id, config) {
    const frame = document.createElement('iframe');
    frame.srcdoc = '<textarea aria-label="Document input"></textarea>';
    frame.onload = () => {
      const input = frame.contentDocument.querySelector('textarea');
      input.readOnly = config.editorConfig.mode === 'view';
      input.oninput = () => {
        config.events.onDocumentStateChange({ data: true });
        config.events.onDocumentStateChange({ data: false });
      };
      config.events.onDocumentReady();
    };
    document.getElementById(id).replaceWith(frame);
    return { destroyEditor: () => frame.remove(), requestClose: () => config.events.onRequestClose() };
  } };
}

export async function serveOfficeFixture(page, { pages = ['Reading preview'], saved } = {}) {
  const pdf = await PDFDocument.create();
  for (const text of pages) pdf.addPage().drawText(text, { x: 50, y: 760, size: 14 });
  const projection = Buffer.from(await pdf.save());
  const sessions = new Map();
  await page.route(apiUrl, route => route.fulfill({ contentType: 'application/javascript', body: '(' + installTestApi.toString() + ')()' }));
  await page.route('**/api/office/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const headers = { 'Access-Control-Allow-Origin': request.headers().origin ?? '*',
      'Access-Control-Allow-Headers': 'content-type,x-thoughtdag-office,authorization', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
      'Access-Control-Expose-Headers': 'x-document-revision' };
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    const reply = json => route.fulfill({ headers, json });
    if (url.pathname === '/api/office/sessions') {
      const { content, name, mode } = request.postDataJSON();
      const id = 'test-' + sessions.size;
      const session = { id, content, baseRevision: revision(content), draftRevision: revision(content), recoveredDraft: false,
        apiUrl, clientToken: id, config: { token: id, documentType: 'word', editorConfig: { mode },
          document: { key: id, title: name, fileType: 'docx', url: 'https://document-service.test/document' } } };
      sessions.set(id, session);
      return reply(session);
    }
    const [, id, action] = /^\/api\/office\/sessions\/([^/]+)\/(\w+)$/.exec(url.pathname) ?? [];
    const session = sessions.get(id);
    if (!session) return route.fallback();
    assert.equal(request.headers().authorization, 'Bearer ' + session.clientToken);
    if (action === 'preview') {
      const wanted = url.searchParams.get('revision');
      assert.ok([session.baseRevision, session.draftRevision].includes(wanted));
      return route.fulfill({ headers: { ...headers, 'x-document-revision': wanted }, contentType: 'application/pdf', body: projection });
    }
    if (action === 'save') {
      assert.equal(session.config.editorConfig.mode, 'edit');
      assert.ok(saved || request.postDataJSON().purpose === 'reading', 'Unexpected explicit save');
      if (saved) session.content = saved.toString('base64');
      session.draftRevision = revision(session.content);
      return reply(session);
    }
    if (action === 'ack') {
      assert.equal(request.postDataJSON().revision, session.draftRevision);
      session.baseRevision = session.draftRevision;
      return reply({ ...session, acknowledged: true });
    }
    if (action === 'status') return reply({ ...session, hasDraft: session.baseRevision !== session.draftRevision });
    if (action === 'close') return reply({ closed: true });
    if (action === 'document') return reply(session);
    throw Error('Unexpected office request ' + url.pathname);
  });
}

export async function editOfficeFixture(page, card, text) {
  await card.locator('[data-office-open]').click();
  await card.locator('[data-office-ready="true"]').waitFor();
  const input = page.frameLocator('[data-office-frame]:visible > iframe').getByRole('textbox');
  await input.fill(text);
  await card.locator('[data-office-dirty="true"]').waitFor();
  return input;
}
