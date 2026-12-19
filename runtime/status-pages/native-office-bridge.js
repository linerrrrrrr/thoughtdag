// Desktop Editors 10.0.0 Windows x64. Both frames live on the isolated asset
// origin. The application owns the session and performs authenticated x2t jobs.
(() => {
  'use strict';
  const types = new Map([['docx', 'word'], ['xlsx', 'cell'], ['pptx', 'slide']]);
  const view = () => document.querySelector('iframe')?.contentWindow;
  const api = () => view()?.Asc?.editor || view()?.editor;
  let port, ready, editable, format, media, anchor, composing, editingCell, acceptingCell;
  const send = type => port.postMessage({ type });
  const invalidate = () => { anchor = undefined; };
  const changed = () => {
    invalidate();
    if (editable && ready && !acceptingCell) send('changed');
  };
  const noop = () => {};

  // The desktop launcher normally builds the font picker sprite. Encode
  // the pinned catalog as the SDK's row-indexed RLE alpha mask in memory.
  function fontLabels(names, ratio, rowHeight) {
    const width = 300 * ratio, height = rowHeight * ratio;
    const ctx = new OffscreenCanvas(width, height * names.length).getContext('2d');
    ctx.scale(ratio, ratio);
    names.forEach((name, i) => {
      ctx.font = '14px "' + name.replaceAll('"', '') + '", sans-serif';
      ctx.fillText(name, 4, rowHeight * i + rowHeight / 2 + 5, 292);
    });
    const pixels = ctx.getImageData(0, 0, width, height * names.length).data;
    const header = new DataView(new ArrayBuffer(12));
    [width, height, names.length].forEach((value, i) => header.setUint32(i * 4, value));
    const bytes = [];
    for (let i = 3; i < pixels.length; i += 4) {
      if (pixels[i]) bytes.push(pixels[i]);
      else {
        let count = 1;
        while (count < 255 && pixels[i + 4] === 0) { count++; i += 4; }
        bytes.push(0, count);
      }
    }
    return URL.createObjectURL(new Blob([header, new Uint8Array(bytes)], { type: 'application/octet-stream' }));
  }

  function installDesktop({ buffer, title }) {
    const win = view();
    // Translate only the SDK's virtual font slots and this document's media.
    // No filesystem URL or document-serving endpoint is exposed to the SDK.
    const names = [];
    api().asc_registerCallback('asc_onInitEditorFonts', fonts => {
      for (const font of fonts) names[font.asc_getFontThumbnail()] = font.asc_getFontName();
    });
    const xhr = win.XMLHttpRequest.prototype;
    const open = xhr.open;
    xhr.open = function(method, url, ...rest) {
      const labels = /\/fonts_thumbnail(?:_ea)?(?:@(1\.25|1\.5|1\.75|2)x)?\.png\.bin$/.exec(url);
      if (labels && names.length) {
        const blob = fontLabels(names, Number(labels[1] || 1), win.Asc.FONT_THUMBNAIL_HEIGHT || 28);
        this.addEventListener('loadend', () => URL.revokeObjectURL(blob), { once: true });
        return open.call(this, method, blob, ...rest);
      }
      const slot = /^ascdesktop:\/\/fonts\/(\d+)$/.exec(url);
      return open.call(this, method, slot ? '/fonts/' + slot[1] : url, ...rest);
    };
    const image = win.HTMLImageElement.prototype;
    const src = Object.getOwnPropertyDescriptor(image, 'src');
    const dataUrl = name => {
      const type = name.split('.').at(-1).toLowerCase().replace(/^jpg$/, 'jpeg').replace(/^svg$/, 'svg+xml');
      return Object.hasOwn(media, name) ? 'data:image/' + type + ';base64,' + media[name] : '';
    };
    Object.defineProperty(image, 'src', {
      ...src, set(url) {
        const local = /^file:\/\/\/thoughtdag\/media\/([^/]+)$/.exec(url);
        src.set.call(this, local ? dataUrl(local[1]) : url);
      },
    });

    function addImage(url) {
      if (Object.hasOwn(media, url)) return url;
      const match = /^data:image\/(png|jpeg|gif|webp);base64,([a-z0-9+/=]+)$/i.exec(url);
      if (!match || match[2].length > 32 * 1024 * 1024) return '';
      const name = 'image-' + crypto.randomUUID() + '.' + match[1];
      media[name] = match[2];
      return name;
    }
    function pickImages(type, multiple, callback) {
      if (type !== 'images' || !editable) return callback([]);
      const picker = document.createElement('input');
      picker.type = 'file';
      picker.accept = 'image/png,image/jpeg,image/gif,image/webp';
      picker.multiple = !!multiple;
      picker.oncancel = () => callback([]);
      picker.onchange = async () => {
        const names = [];
        for (const file of picker.files) {
          if (file.size > 24 * 1024 * 1024) continue;
          const data = await new Promise(resolve => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => resolve('');
            reader.readAsDataURL(file);
          });
          const name = addImage(data);
          if (name) names.push(name);
        }
        callback(names);
      };
      picker.click();
    }
    win.AscDesktopEditor = {
      LocalStartOpen() {
        setTimeout(() => {
          try { win.DesktopOfflineAppDocumentEndLoad('/thoughtdag', 'binary_content://local', buffer.byteLength); }
          catch { send('error'); }
        }, 0);
      },
      GetOpenedFile: () => buffer,
      CheckUserId: () => 'local',
      IsLocalFile: () => true,
      IsLocalFileExist: () => false,
      CheckNeedWheel: () => true,
      LocalFileGetSourcePath: () => '/thoughtdag/' + title,
      LocalFileGetOpenChangesCount: () => 0,
      LocalFileGetSaved: () => true,
      SetDocumentName: noop,
      // The player occupies its existing host. Do not resize the desktop window.
      SetFullscreen: noop,
      endReporter: noop,
      onDocumentContentReady: noop,
      onFileLockedClose(active) {
        editingCell = active;
        changed();
      },
      onDocumentModifiedChanged(modified) {
        if (modified && format === 'xlsx') changed();
      },
      LocalFileSaveChanges: noop,
      LocalFileSave() {
        if (editable && ready) send('save');
      },
      LocalFileGetImageUrl: addImage,
      GetImageBase64: url => dataUrl(url.split('/').at(-1)),
      OpenFilenameDialog: pickImages,
      GetDropFiles: () => [],
      IsSupportMedia: () => false,
      IsProtectionSupport: () => false,
      isSupportNetworkFunctionality: () => false,
      isSupportPlugins: () => false,
      GetInstallPlugins: () => '[{"url":"","pluginsData":[]},{"url":"","pluginsData":[]}]',
      SpellCheck: noop,
    };
    win.addEventListener('pointerdown', invalidate, true);
    win.addEventListener('compositionstart', () => { composing = true; invalidate(); }, true);
    win.addEventListener('compositionend', () => { composing = false; }, true);
    win.addEventListener('keydown', event => {
      invalidate();
      if (!editable || !event.isTrusted || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey
        || composing || event.isComposing || event.keyCode === 229 || event.code !== 'KeyS') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      send('save');
    }, true);
    win.addEventListener('click', event => {
      if (!editable || !event.isTrusted || !event.target.closest?.('#fm-btn-save, #slot-btn-save, [data-layout-name="header-save"]')) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      send('save');
    }, true);
  }

  function rangeSize(range) {
    if (typeof range !== 'string' || !/^[A-Z]{1,3}[1-9]\d{0,6}(?::[A-Z]{1,3}[1-9]\d{0,6})?$/.test(range)) return 0;
    const [first, last = first] = range.split(':').map(value => {
      const column = value.match(/[A-Z]+/)[0];
      return {
        x: [...column].reduce((sum, c) => sum * 26 + c.charCodeAt(0) - 64, 0),
        y: Number(value.slice(column.length)),
      };
    });
    if (first.x > last.x || first.y > last.y || last.x > 16384 || last.y > 1048576) return 0;
    return (last.x - first.x + 1) * (last.y - first.y + 1);
  }

  function readSelection() {
    const editor = api();
    const selected = editor.asc_GetSelectedText(false) || '';
    if (format !== 'xlsx') return { text: selected, page: editor.getCurrentPage() + 1 };
    const sheet = editor.asc_getWorksheetName(editor.asc_getActiveWorksheetIndex());
    const range = editor.asc_getActiveRangeStr(undefined, false, true);
    if (selected || editingCell) return { sheet, range, text: selected };
    // Do not materialize an entire sheet or silently substitute the active
    // cell for a larger selection. The host can ask for a narrower range.
    const size = rangeSize(range);
    if (!size || size > 4096) return { sheet, range, text: '' };
    const cells = editor.getJsApi().GetActiveSheet().GetRange(range);
    const lines = value => Array.isArray(value) ? value.map(row => row.join('\t')).join('\n') : String(value ?? '');
    const text = lines(cells.GetText());
    const expressions = lines(cells.GetFormula());
    const formula = /(?:^|[\n\t])=/.test(expressions) ? expressions : undefined;
    return { sheet, range, text, formula };
  }

  function navigate({ page, sheet, range }) {
    const editor = api();
    if (editingCell) return false;
    invalidate();
    if (format !== 'xlsx') {
      if (!Number.isSafeInteger(page) || page < 1 || page > editor.getCountPages()) return false;
      editor.goToPage(page - 1);
      return true;
    }
    if (typeof sheet !== 'string' || !sheet || (range !== undefined && !rangeSize(range))) return false;
    const count = editor.asc_getWorksheetsCount();
    for (let index = 0; index < count; index++) {
      if (editor.asc_getWorksheetName(index) !== sheet || editor.asc_isWorksheetHidden(index)) continue;
      if (editor.asc_getActiveWorksheetIndex() !== index) editor.asc_showWorksheet(index);
      if (editor.asc_getActiveWorksheetIndex() !== index) return false;
      if (!range) return true;
      editor.asc_findCell(range);
      return editor.asc_getActiveRangeStr(undefined, false, true) === range;
    }
    return false;
  }

  function selection({ type, id, before, text, target }) {
    const respond = value => port.postMessage({ type: 'selection', id, value });
    if (!ready || composing) return respond();
    if (type === 'navigate') return respond(navigate(target) ? { text: '' } : undefined);
    const current = readSelection();
    if (type === 'selection') {
      anchor ||= crypto.randomUUID();
      return respond({ ...current, anchor });
    }
    // A preview belongs to a live selection. Matching text alone cannot
    // distinguish repeated passages. Reject any input or move since capture.
    if (!editable || !anchor || before?.anchor !== anchor || !current.text
      || !['text', 'page', 'sheet', 'range', 'formula'].every(key => before[key] === current[key])
      || typeof text !== 'string' || !text.trim() || text.length > 100_000
      || (format === 'xlsx' && (!/^[A-Z]+\d+$/.test(current.range) || /[\t\r\n]/.test(text)
        || editingCell || !api().asc_getCellInfo().asc_getText()))) return respond();
    invalidate();
    const safe = text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replace(/\r?\n/g, '<br>');
    api().asc_PasteHtmlAsText('<span>' + safe + '</span>', () => {
      changed();
      respond({ text });
    }, () => respond(), true);
  }

  function open(data) {
    format = data.fileType;
    media = data.media;
    editable = data.mode === 'edit';
    if (!types.has(format) || !media || !['edit', 'view'].includes(data.mode)) return send('error');
    port.onmessage = ({ data: request }) => {
      try {
        if (['selection', 'replace', 'navigate'].includes(request?.type)) return selection(request);
        if (!editable || !ready || request?.type !== 'export' || request.format !== format) return send('error');
        if (composing || (editingCell && request.purpose !== 'commit')) {
          return port.postMessage({ type: 'busy', id: request.id });
        }
        const editor = api();
        if (editingCell) {
          acceptingCell = true;
          try {
            if (!editor.asc_closeCellEditor(false) || editingCell) return port.postMessage({ type: 'busy', id: request.id });
          } finally { acceptingCell = false; }
        }
        const source = editor.asc_nativeGetFile();
        if (typeof source !== 'string' || !source) return send('error');
        const buffer = new TextEncoder().encode(source).buffer;
        port.postMessage({ type: 'result', id: request.id, buffer, media }, [buffer]);
      } catch { send('error'); }
    };
    new window.DocsAPI.DocEditor('editor', {
      documentType: types.get(format), width: '100%', height: '100%',
      document: {
        key: crypto.randomUUID(), fileType: format, title: data.title, url: '_offline_', isForm: false,
        permissions: { edit: editable, review: editable, comment: editable, download: false, print: false },
      },
      editorConfig: {
        mode: data.mode, lang: data.lang, user: { id: 'local', name: 'ThoughtDAG' },
        customization: { autosave: false, plugins: false, macros: false, help: false,
          compactHeader: true, compactToolbar: true, toolbarHideFileName: true },
      },
      events: {
        onAppReady() {
          try { installDesktop(data); } catch { send('error'); }
        },
        onDocumentReady() {
          if (ready) return;
          if (editable) api().asc_registerCallback('asc_onDocumentChanged', changed);
          ready = true;
          send('ready');
        },
        onDocumentStateChange(event) { if (event.data) changed(); },
        onRequestClose() { send('close'); },
        onError() { send('error'); },
      },
    });
  }

  window.addEventListener('message', event => {
    if (port || event.data?.type !== 'open' || event.source !== parent || parent !== top || parent === window
      || !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(event.origin)
      || event.ports.length !== 1 || !(event.data.buffer instanceof ArrayBuffer)) return;
    port = event.ports[0];
    try { open(event.data); } catch { send('error'); }
  });
  window.addEventListener('pagehide', () => port?.close());
})();
