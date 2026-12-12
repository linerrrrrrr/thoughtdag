// Browser integration fixture for one revision of a blank document. The caller
// owns the canvas file, verifies OOXML and persists it before acknowledging.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

async function waitForEditor(page, stage, timeout) {
  await page.waitForFunction(stage => {
    const state = window.activeOffice;
    if (state.error) throw new Error('Document editor ' + stage + ' failed (' + state.error + ')');
    return stage === 'open' ? state.ready : state.edits > 0 && !state.pending;
  }, stage, { timeout, polling: 100 });
}

export async function editNativeOrServer({ page, format, remote, marker, previous = [] }) {
  assert.ok(['docx', 'xlsx', 'pptx'].includes(format));
  assert.equal(remote.config.document.fileType, format);
  assert.equal(remote.config.editorConfig.mode, 'edit');
  assert.ok(remote.native ? remote.embeddedOrigin : remote.apiUrl && !remote.embeddedOrigin);
  assert.equal(remote.baseRevision, remote.draftRevision, 'Unexpected pre-existing draft');
  assert.match(marker, /^[A-Za-z0-9_-]+$/);
  assert.ok(Array.isArray(previous) && !previous.includes(marker));
  const timings = {};
  let start = performance.now();
  await page.evaluate(async session => {
    if (window.activeOffice) throw new Error('Finish the previous editor first');
    const host = document.getElementById('editor-shell');
    const mount = document.createElement('div');
    mount.id = 'document-' + crypto.randomUUID();
    host.replaceChildren(mount);
    const state = window.activeOffice = {
      id: session.id, ready: false, pending: false, edits: 0, sent: 0, error: null,
    };
    const events = {
      onDocumentReady: () => { state.ready = true; },
      onDocumentStateChange({ data }) {
        if (typeof data !== 'boolean') return;
        if (data) state.edits++;
        else state.sent++;
        state.pending = !session.native && data;
      },
      onError({ data }) {
        const code = data?.errorCode ?? data?.code;
        state.error = typeof code === 'number' || /^[a-z-]{1,64}$/.test(code) ? String(code) : 'unknown';
      },
      onRequestRefreshFile() { state.error = 'expired-key'; },
    };
    if (session.native) {
      state.instance = await window.office.createEmbeddedEditor(mount, session, events);
    } else {
      const api = await window.office.loadOfficeApi(session.apiUrl);
      state.instance = new api.DocEditor(mount.id, { ...session.config, events });
    }
  }, remote);
  await waitForEditor(page, 'open', 120000);
  const frame = page.locator('#editor-shell > iframe');
  await frame.waitFor();
  // The engine emits ready before the first paint of the zoomed content.
  await page.waitForTimeout(700);
  const rect = await frame.boundingBox();
  assert.ok(rect && rect.width >= 900 && rect.height >= 650, 'Expected a desktop document viewport');
  assert.equal(await page.evaluate(() => window.activeOffice.edits), 0, 'Opening changed the document');
  timings.openMs = Math.round(performance.now() - start);

  start = performance.now();
  await page.mouse.click(rect.x + rect.width * (format === 'pptx' ? .595 : .46),
    rect.y + rect.height * (format === 'pptx' ? .5 : .53));
  await page.keyboard.press(format === 'xlsx' ? 'Control+Home' : 'Control+End');
  if (format === 'xlsx') {
    for (let i = 0; i < previous.length; i++) await page.keyboard.press('ArrowRight');
  } else if (previous.length) {
    await page.keyboard.press('Enter');
  }
  await page.keyboard.type(marker, { delay: 26 });
  if (format === 'xlsx') await page.keyboard.press('Enter');
  // Let the last keystroke cross the frame boundary. Server edits must have
  // produced both dirty and sent notifications before the force-save request.
  await page.waitForTimeout(350);
  await waitForEditor(page, 'input', remote.native ? 6000 : 45000);
  timings.inputMs = Math.round(performance.now() - start);

  start = performance.now();
  const result = await page.evaluate(async session => {
    const { office, activeOffice: state } = window;
    const snapshot = session.native
      ? await office.officeDocumentSnapshot(session, false, await state.instance.flushDraft('commit'))
      : await office.officeDocumentSnapshot(session, true);
    const status = await office.officeSessionStatus(session);
    if (state.error || state.pending || !status.hasDraft || status.draftRevision !== snapshot.draftRevision
      || status.baseRevision !== session.baseRevision || snapshot.baseRevision !== session.baseRevision) {
      throw new Error('The requested revision is not the active uncommitted draft');
    }
    return { snapshot, events: { ready: state.ready, edits: state.edits, sent: state.sent } };
  }, remote);
  timings.captureMs = Math.round(performance.now() - start);
  const { snapshot } = result;
  assert.notEqual(snapshot.draftRevision, remote.baseRevision);
  assert.equal(createHash('sha256').update(Buffer.from(snapshot.content, 'base64')).digest('hex'), snapshot.draftRevision);
  return { ...result, timings };
}

export async function finishEditor({ page, remote, snapshot }) {
  assert.equal(snapshot.baseRevision, remote.baseRevision);
  await page.evaluate(async ({ session, revision }) => {
    const { office, activeOffice: state } = window;
    if (!state || state.id !== session.id || state.pending || state.error) throw new Error('Unexpected editor state');
    await office.acknowledgeOfficeDocument(session, revision, session.baseRevision);
    const status = await office.officeSessionStatus(session);
    if (status.hasDraft || status.baseRevision !== revision || status.draftRevision !== revision) {
      throw new Error('The acknowledged file does not match the editor');
    }
    await office.closeOfficeDocument(session, status, false);
    state.instance.destroyEditor();
    delete window.activeOffice;
    document.getElementById('editor-shell').replaceChildren();
  }, { session: remote, revision: snapshot.draftRevision });
  assert.equal(await page.locator('#editor-shell iframe').count(), 0);
}
