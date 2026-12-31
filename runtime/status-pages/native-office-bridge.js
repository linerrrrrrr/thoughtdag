// Desktop Editors 10.0.0 Windows x64. Both frames live on the isolated asset
// origin. The application owns the session and performs authenticated x2t jobs.
import { initializeDocxView } from './office-docx-view.js';

(() => {
  'use strict';
  const types = new Map([['docx', 'word'], ['xlsx', 'cell'], ['pptx', 'slide']]);
  const view = () => document.querySelector('iframe')?.contentWindow;
  const api = () => view()?.Asc?.editor || view()?.editor;
  let port, ready, editable, format, media, anchor, composing, editingCell, acceptingCell;
  let resizeId, resumeOpen;
  let topicBody, topicImage, topicInsertion, topicViewport, updateTopic, measureTopic;
  const send = type => port.postMessage({ type });
  const invalidate = () => { anchor = undefined; };
  let cancelReading;
  const changed = () => {
    invalidate();
    if (editable && ready && !acceptingCell) send('changed');
    if (topicBody) measureTopic?.();
    if (topicInsertion) {
      clearTimeout(topicInsertion);
      topicInsertion = undefined;
      send('topicInserted');
    }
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

  function installDesktop(data) {
    const { title } = data;
    const win = view();
    // The SDK focuses #editor_sdk while booting. An inert outer iframe
    // doesn't prevent its child document from blurring the canvas mid-drag.
    if (topicBody && !data.buffer) win.document.documentElement.inert = true;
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
      if (topicBody && topicImage) {
        const name = addImage(topicImage);
        topicImage = undefined;
        return callback(name ? [name] : []);
      }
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
        const load = () => setTimeout(() => {
          try { win.DesktopOfflineAppDocumentEndLoad('/thoughtdag', 'binary_content://local', data.buffer.byteLength); }
          catch { send('error'); }
        }, 0);
        if (data.buffer) load();
        else {
          resumeOpen = load;
          win.AscCommon?.yI?.xud?.(['Cambria Math', 'Times New Roman', 'SimHei'], noop);
        }
      },
      GetOpenedFile: () => data.buffer,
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
    if (!topicBody) observeReading(win);
    win.addEventListener('pointerdown', invalidate, true);
    win.addEventListener('compositionstart', () => { composing = true; invalidate(); }, true);
    win.addEventListener('compositionend', () => { composing = false; }, true);
    win.addEventListener('keydown', event => {
      if (resizeId && event.key === 'Escape' && event.isTrusted && !composing && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        event.stopImmediatePropagation();
        port.postMessage({ type: 'cancelResize', id: resizeId });
        return;
      }
      invalidate();
      if (topicBody && editable && ready && event.isTrusted && !composing && !event.isComposing && event.keyCode !== 229) {
        if (event.altKey && !event.ctrlKey && !event.metaKey && event.code === 'Equal') {
          event.preventDefault();
          event.stopImmediatePropagation();
          if (!event.repeat) startEquation();
          return;
        }
        const cancel = event.key === 'Escape' &&
          ![...win.document.querySelectorAll('.modal.in, .dropdown-menu, .menu-shown, .asc-window')]
            .some(el => el.offsetHeight && win.getComputedStyle(el).visibility !== 'hidden');
        if (cancel || (event.key === 'Enter' && (event.ctrlKey || event.metaKey))) {
          event.preventDefault();
          event.stopImmediatePropagation();
          send(cancel ? 'topicCancel' : 'save');
          return;
        }
      }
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

  // The SDK draws text on a canvas. Sample its text API only after a real
  // selection gesture. Never request cell ranges, formulas or clipboard data.
  function observeReading(win) {
    const movement = /^(ArrowLeft|ArrowRight|ArrowUp|ArrowDown|Home|End|PageUp|PageDown)$/;
    let pointer, keyboard, timer, recorded = false;
    const finish = (cancel = false) => {
      pointer = keyboard = undefined;
      clearTimeout(timer);
      if (recorded) send(cancel ? 'readingCancelled' : 'readingFinished');
      recorded = false;
    };
    cancelReading = () => finish(true);
    const eligible = e => ready && !composing && !e.isComposing && e.keyCode !== 229 && e.isTrusted &&
      (format !== 'xlsx' || editingCell) && e.target?.closest?.('#editor_sdk,#area_id,#id_main,#ws-canvas') &&
      !e.target.closest('button,[role="menu"],.asc-window,input[type="search"]');
    const sample = at => {
      const ms = Math.min(30000, Math.round(performance.now() - at));
      timer = setTimeout(() => {
        if (!ready || composing || win.document.hidden || !win.document.hasFocus()) return;
        try {
          const text = api().asc_GetSelectedText(false)?.trim();
          if (!text || text.length > 65536) return;
          port.postMessage({ type: 'readingSelection', text, ms });
          recorded = true;
        } catch { /* Not every SDK object offers a text selection. */ }
      }, 450);
    };
    win.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      finish();
      if (eligible(e) && e.isPrimary && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
        pointer = { id: e.pointerId, x: e.clientX, y: e.clientY, at: performance.now() };
      }
    }, true);
    win.addEventListener('pointerup', e => {
      const start = pointer;
      pointer = undefined;
      if (start && start.id === e.pointerId && eligible(e) &&
        Math.hypot(e.clientX - start.x, e.clientY - start.y) >= 3) sample(start.at);
    }, true);
    win.addEventListener('keydown', e => {
      if (/^(Shift|Control|Meta|Alt)$/.test(e.key)) return;
      const extending = e.shiftKey && !e.altKey && movement.test(e.key) && eligible(e);
      if (extending && keyboard !== undefined) return;
      const navigating = movement.test(e.key) || e.key === 'Escape' || e.key === 'Tab' ||
        ((e.ctrlKey || e.metaKey) && e.code === 'KeyS');
      finish(extending || !navigating);
      if (extending) keyboard = performance.now();
    }, true);
    win.addEventListener('keyup', e => {
      if (keyboard === undefined || !movement.test(e.key)) return;
      if (eligible(e)) sample(keyboard);
      keyboard = undefined;
    }, true);
    for (const type of ['beforeinput', 'input', 'compositionstart', 'cut', 'copy', 'paste', 'dragstart', 'drop', 'pointercancel']) {
      win.addEventListener(type, cancelReading, true);
    }
    win.addEventListener('blur', () => finish());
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

  // Keep selection, reordering and unsaved previews in the slide SDK.
  // Its default 67.5 mm sidebar is too tall when moved below the slide.
  function layoutSlideThumbnails() {
    const win = view(), editor = api();
    const bottom = win.AscCommon?.thumbnailsPositionMap?.bottom;
    const host = win.document.getElementById('editor_sdk');
    const strip = editor.va?.Um?.[0]; // Desktop Editors 10.0 splitter, in mm
    if (!host || bottom == null || !editor.asc_SetThumbnailsPosition || !strip?.setPosition) return;
    editor.asc_SetThumbnailsPosition(bottom);
    // Reapply the current ruler insets after the SDK rebuilds its panes.
    editor.va.dnc?.();
    let applied;
    const resize = () => {
      const height = host.clientHeight;
      if (!height) return;
      // Stop managing the strip once the user hides or resizes it.
      if (applied !== undefined && strip.position !== applied) return observer.disconnect();
      const next = height < 216 ? 0 : height < 340 ? 24 : 30;
      if (next === applied) return;
      if (next) strip.setPosition(next, true);
      editor.ShowThumbnails(next > 0);
      applied = strip.position;
    };
    const observer = new win.ResizeObserver(resize);
    observer.observe(host);
    resize();
  }

  // Measure only on request. The native drawing surface uses its own zoom
  // and can have rulers or side panels outside the visible paper.
  function readerWidth() {
    const win = view(), editor = api();
    const viewer = win.document.getElementById('id_viewer');
    if (!viewer?.offsetWidth) return;
    const page = editor.getCurrentPage();
    const bounds = editor.wa?.Ec?.dl?.[page]?.zp;
    const paper = bounds?.right - bounds?.left;
    if (!(paper > 0)) return;
    const visible = viewer.getBoundingClientRect().width;
    // The editor needs a 20 px margin on each side to hide its horizontal
    // scrollbar. Allow another 4 px per edge for fractional scaling.
    return Math.ceil(win.innerWidth - visible + (paper + 48) * visible / viewer.offsetWidth);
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

  // Resolve an approved Word paragraph against the live editor, never by a
  // global find. Select only the changed span, leaving neighboring runs intact.
  function paragraphRange(number, before, after) {
    if (format !== 'docx' || topicBody || !editable || !Number.isSafeInteger(number) || number < 1 ||
      typeof before !== 'string' || !before || !after?.trim() || after.length > 100000 || /[\t\r\n]/.test(after)) return;
    const sdk = view().AscBuilder?.Word?.Api || view().Api;
    const paragraph = sdk?.GetDocument?.().GetAllParagraphs?.()[number - 1];
    if (!paragraph || paragraph.GetText({ Math: false }).replace(/\r?\n$/, '') !== before) return;
    for (let i = 0; i < paragraph.GetElementsCount(); i++) {
      if (paragraph.GetElement(i)?.GetClassType?.() !== 'run') return;
    }
    const a = Array.from(before), b = Array.from(after);
    let start = 0, end = a.length, last = b.length;
    while (start < end && a[start] === b[start]) start++;
    while (end > start && last > start && a[end-1] === b[last-1]) { end--; last--; }
    if (end === start || !b.slice(start,last).join('').trim()) {
      if (start) start--;
      else if (end < a.length) { end++; last++; }
    }
    const previous = a.slice(start,end).join(''), text = b.slice(start,last).join('');
    if (!previous || !text.trim()) return;
    const range = paragraph.GetRange(start, end);
    if (range?.GetText() !== previous || paragraph.GetRange(0,end)?.GetText() !== a.slice(0,end).join('')) return;
    cancelReading?.();
    range.Select();
    if (readSelection().text !== previous) return;
    return { text, paragraph };
  }

  function selection({ type, id, before, text, target, paragraph }) {
    const respond = value => port.postMessage({ type: 'selection', id, value });
    if (!ready || composing) return respond();
    if (type === 'navigate') return respond(navigate(target) ? { text: '' } : undefined);
    if (type === 'paragraph') {
      try {
        const editor = api();
        if (typeof editor.asc_AddText !== 'function') return respond();
        const replacement = paragraphRange(paragraph, before?.text, text);
        if (!replacement) return respond();
        // An HTML paste may insert an extra paragraph break in Word.
        // Use native inline insertion and retain the editor's undo step.
        invalidate();
        editor.asc_AddText(replacement.text);
        changed();
        if (replacement.paragraph.GetText({ Math: false }).replace(/\r?\n$/, '') !== text) return respond();
        return respond({ text });
      } catch { return respond(); }
    }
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
    pasteSelection(text, respond);
  }

  function pasteSelection(text, respond) {
    cancelReading?.();
    invalidate();
    if (format === 'docx' && !/[\r\n\t]/.test(text) && typeof api().asc_AddText === 'function') {
      api().asc_AddText(text);
      changed();
      return respond({ text });
    }
    const safe = text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replace(/\r?\n/g, '<br>');
    api().asc_PasteHtmlAsText('<span>' + safe + '</span>', () => {
      changed();
      respond({ text });
    }, () => respond(), true);
  }

  function startEquation() {
    const ribbon = view().DE.getController('Toolbar').toolbar;
    if (ribbon.lastPanel !== 'ins') ribbon.setTab('ins');
    api().asc_AddMath();
  }

  // Run the native ribbon commands on the focused document, including the
  // same blank equation as Alt+=. Space builds up native linear math.
  function topicAction({ action, image }) {
    if (!topicBody || !ready || composing) return send('topicActionFailed');
    const editor = api();
    topicInsertion = setTimeout(() => {
      topicInsertion = undefined;
      send('topicActionFailed');
    }, 8000);
    if (action === 'formula') startEquation();
    else if (action === 'table') editor.put_Table(3, 3);
    else if (action === 'image' && typeof image === 'string' && image) {
      topicImage = image;
      try { editor.AddImage(); } finally { topicImage = undefined; }
    }
    if (!view().document.hasFocus()) {
      view().frameElement.focus({ preventScroll: true });
      editor.asc_enableKeyEvents(true);
      editor.pluginMethod_FocusEditor();
    }
  }

  const themeId = dark => dark ? 'theme-night' : 'theme-white';

  // Apply the SDK skin in this frame only. The normal theme picker persists
  // a preference on the shared asset origin, affecting other open documents.
  function refreshInterface(win, dark) {
    const storage = win.Common.localStorage;
    const read = storage.getItem;
    try {
      storage.getItem = key => key === 'ui-theme-id' ? themeId(dark) : read.call(storage, key);
      win.Common.UI.Themes.refreshTheme(true);
    } finally { storage.getItem = read; }
  }

  function syncDocumentTheme(dark) {
    document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
    if (!ready) return;
    const win = view();
    if (!win?.Common?.UI?.Themes || win.document.body.classList.contains(themeId(dark))) return;
    refreshInterface(win, dark);
  }

  // Keep the editor's tab strip, panels, split buttons and galleries intact.
  // Page layout, headers and collaboration have no role on a continuous note.
  function bindTopic(data) {
    const win = view(), doc = win.document, editor = api();
    // The pinned SDK snaps 165% to its 150% preset, then shrinks the whole
    // UI to 10/11. The host clips and positions the toolbar in CSS pixels.
    // Give this document's drawing and hit testing the same pixel ratio.
    const common = win.AscCommon;
    if (typeof common?.A_i === 'function' && typeof common.Lc?.tKd === 'function') {
      common.A_i = () => ({ zoom: 1, devicePixelRatio: win.devicePixelRatio, CGd: win.devicePixelRatio, XKd: false });
      common.Lc.tKd();
    }
    const style = doc.createElement('style');
    style.textContent = `
      html { zoom:1!important }
      #viewport-vbox-layout>.middle, #viewport-hbox-layout { position:static!important }
      #editor-container {
        position:absolute!important;
        top:calc(var(--top) - 19px)!important; left:calc(var(--td-paper-left) + 8px)!important;
        width:calc(var(--td-paper-width) - 2px)!important; height:calc(var(--td-paper-height) + 19px)!important
      }
      #toolbar {
        position:fixed!important; inset:var(--td-dock-top) auto auto var(--td-dock-left)!important;
        zoom:var(--td-ui); margin:0!important; padding:0!important;
        width:var(--ribbon)!important; min-width:0!important; height:var(--td-height)!important; z-index:970!important;
        box-sizing:border-box; background:var(--td-card)!important; border:0!important;
        border-radius:0!important; color:var(--td-ink); box-shadow:none!important;
        --background-toolbar:var(--td-card); --background-toolbar-controls:var(--td-card);
        --background-toolbar-header-word:var(--td-card); --background-toolbar-tab:var(--td-wash);
        --text-normal:var(--td-ink); --text-normal-pressed:var(--td-accent);
        --border-control:var(--td-line); --border-toolbar:var(--td-line); --border-divider:var(--td-line);
        --shadow-toolbar:none; --border-radius-toolbar:0
      }
      #toolbar>.toolbar, #toolbar .box-tabs, #toolbar .box-controls, #toolbar .tabs, #toolbar .extra.left {
        background:transparent!important; box-shadow:none!important; border-radius:0!important
      }
      #toolbar[data-collapsed], #toolbar[data-collapsed] ~ .middle #equation-container { visibility:hidden!important }
      #toolbar .box-tabs, #toolbar .box-controls, #toolbar .tabs {
        width:var(--ribbon)!important; min-width:0!important; padding:0!important; margin:0!important;
      }
      #toolbar .box-tabs, #toolbar .tabs, #toolbar .tabs ul, #toolbar .ribtab { height:44px!important }
      #toolbar .tabs { overflow-x:auto!important; scrollbar-width:thin }
      #toolbar .tabs ul {
        display:flex!important; align-items:stretch; width:max-content!important; min-width:100%;
        margin:0!important; padding:0 10px!important; left:0!important; transform:none!important
      }
      #toolbar .ribtab { flex:1 0 auto; align-content:center; text-align:center; margin:0!important }
      #toolbar .ribtab a, #toolbar .caption { color:var(--td-ink)!important }
      #toolbar .ribtab a { font-size:var(--td-control); font-weight:500; padding-inline:10px!important }
      #toolbar .ribtab.active a { color:var(--td-accent)!important; font-weight:600 }
      #toolbar .ribtab.active:after, #toolbar .ribtab.active a:after { background-color:var(--td-accent)!important }
      #toolbar .separator { background-color:var(--td-line)!important }
      #toolbar .btn-toolbar:not(.disabled):hover { background:var(--td-wash)!important }
      #toolbar .box-tabs .extra, #toolbar .tabs .scroll, #toolbar .panel.static .no-mask.small,
      #toolbar .tabs li:not(:has(:is(#home,#ins,#draw,#layout,#view,#headerfooter,#charttab))),
      #toolbar .panel>.separator, #toolbar .more-box { display:none!important }
      #toolbar>.toolbar, #toolbar .box-panels {
        width:100%!important; min-width:0!important; height:auto!important;
        padding:0!important; margin:0!important; display:block!important; overflow:visible!important
      }
      #toolbar .box-controls {
        height:calc(var(--td-height) - 44px)!important; border-top:1px solid var(--td-line)!important;
        display:block!important; overflow:hidden auto!important; overscroll-behavior:contain; scrollbar-width:thin
      }
      #toolbar .panel.static, #toolbar .panel.active {
        display:flex!important; flex-wrap:wrap; align-items:center; width:calc(var(--ribbon) - 10px)!important;
        min-width:0!important; height:auto!important; margin:0!important; white-space:normal; padding:0 12px!important
      }
      #toolbar .panel.static { justify-content:space-between; padding-block:10px!important; border-bottom:1px solid var(--td-line) }
      #toolbar .panel.static>.group {
        display:flex; flex-wrap:wrap; height:auto!important; align-items:center; gap:16px; padding:0 6px!important;
      }
      #toolbar .panel.static>.group>.elset { display:flex; gap:16px; margin:0!important }
      #toolbar .panel.active>.group {
        display:flex; align-items:center; flex-wrap:wrap; gap:8px; min-width:0; max-width:100%;
        height:auto!important; margin:0!important; padding:12px 6px!important
      }
      #toolbar .panel.active>.group.small, #toolbar .panel[data-tab=home]>.group {
        width:100%!important; flex-direction:column; align-items:flex-start; gap:14px;
      }
      #toolbar .panel.active>.group>.elset {
        display:flex; flex-wrap:wrap; gap:6px; align-items:center; height:auto!important;
        width:100%!important; max-width:100%; margin:0!important; padding:0!important
      }
      #toolbar .panel .btn-slot { margin-inline:0!important; vertical-align:middle }
      #toolbar .panel.active>.group>.elset>.btn-slot { float:none!important }
      #toolbar .panel[data-tab=home] #slot-field-fontname { flex:1; min-width:90px }
      #toolbar #slot-field-fontname .combobox { width:100%!important }
      #toolbar .panel.active { padding:0 14px 16px!important; align-items:flex-start; row-gap:10px }
      #toolbar .panel.active>.group { padding:0 2px!important; gap:8px 4px }
      #toolbar .panel.active>.group>.elset { gap:10px 6px; justify-content:space-between }
      #toolbar .panel.active .btn-slot.text { text-align:center; min-width:54px }
      #toolbar .panel.active .btn-slot.text > .btn-group { min-width:48px }
      #toolbar .panel.active .btn-slot.text .caption { font-size:calc(var(--td-control) - 1px); white-space:normal }
      #toolbar .panel.active>.group>.elset input { font-size:var(--td-control) }
      #toolbar .panel.active>.group:not([style*="display: none"]):has(#slot-btn-replace) {
        flex-direction:row; gap:12px
      }
      #toolbar .panel.active>.group:has(#slot-btn-replace) .elset { width:auto!important }
      #toolbar .panel[data-tab=home] #slot-field-styles { height:56px!important; min-width:0!important }
      #toolbar .panel[data-tab=home] #slot-field-styles>.combo-styles { width:100%!important }
      #toolbar .td-group-name {
        flex:0 0 100%; padding:16px 2px 0; margin:6px 0 2px;
        border-top:1px solid var(--td-line); font-size:var(--td-control);
        font-weight:600; line-height:1.5; color:var(--td-ink); text-align:start
      }
      #toolbar .td-group-name[data-first] { border:0; margin-top:0 }
      #toolbar .panel[data-tab=layout]>.group.small { gap:10px; padding-inline:4px!important }
      #toolbar .panel[data-tab=layout] .elset .btn-slot, #toolbar .panel[data-tab=view] .elset .btn-slot {
        font-size:var(--td-control); text-align:start
      }
      #toolbar .panel[data-tab=view]>.group.small { gap:12px; margin-block:4px!important }
      #toolbar .panel[data-tab=view] .elset { padding:0 4px!important }
      #toolbar .panel[data-tab=view]>.group:has(.slot-field-zoom) {
        flex-direction:row-reverse; align-items:center; flex-wrap:nowrap; gap:8px
      }
      #toolbar .panel[data-tab=view] .elset:has(.slot-lbl-zoom) { width:auto!important }
      #toolbar .panel[data-tab=view] .elset:has(.slot-field-zoom) { flex:1; min-width:0 }
      #toolbar .panel[data-tab=view]>.group.small:not(:has(.slot-field-zoom)) {
        flex:1 1 48%; min-width:min(100%, 160px); align-items:flex-start
      }
      #toolbar .panel[data-tab=view] .elset:has(.slot-field-zoom)>.btn-slot { width:100% }
      #toolbar .panel[data-tab=ins]>.group { align-content:flex-start; gap:8px 4px }
      #toolbar .panel[data-tab=ins]>.group:has(#slot-btn-insequation) { width:100% }
      #toolbar .panel[data-tab=ins]>.group[aria-labelledby=td-ins-text]:not([style*="display: none"]) {
        display:contents
      }
      #toolbar .panel[data-tab=ins]>.group[aria-labelledby=td-ins-text]>.btn-slot {
        order:inherit; margin-inline:2px!important
      }
      #toolbar .panel .btn-toolbar:not(.disabled).active, #toolbar .btn-toolbar:not(.disabled).pressed {
        background-color:color-mix(in srgb, var(--td-accent) 18%, transparent)!important
      }
      #equation-container {
        position:fixed!important; zoom:var(--td-ui); top:calc(var(--td-dock-top) + 48px)!important;
        left:calc(var(--td-dock-left) + 7px)!important; width:min(400px, var(--ribbon) - 14px)!important;
        background:var(--td-card)!important; border-color:var(--td-line)!important; box-shadow:none!important;
        z-index:971!important; margin:0!important; white-space:nowrap!important;
        overflow:auto hidden!important; scrollbar-width:thin
      }
      #equation-container>.btn-slot, #equation-container>*>.btn-group>button {
        min-width:0!important; width:clamp(26px, (var(--ribbon) - 22px) / 13, 30px)!important
      }
      #equation-container .dataview { max-height:min(450px, 100vh - 112px)!important }
      #viewport-vbox-layout:has(#equation-container:not([style*="display: none"])) #toolbar:has(.ribtab.active #ins) .box-controls {
        margin-top:42px!important; height:calc(var(--td-height) - 86px)!important
      }
      #toolbar:not(:has(.ribtab.active #ins)) ~ .middle #equation-container { visibility:hidden }
      /* The SDK positions fixed popups from screen coordinates. */
      :is(#toolbar, #equation-container) .dropdown-menu:not(.dropdown-menu .dropdown-menu) {
        zoom:calc(1 / var(--td-ui))
      }
      #toolbar .btn-slot.compactwidth .inner-box-caption .caption { display:inline!important }
      #toolbar .btn-slot.compactwidth .compact-caret { display:none!important }
      .dropdown-menu { background-color:var(--td-card)!important; border-color:var(--td-line)!important }
      .dropdown-menu .menu-item { color:var(--td-ink)!important }
      html:not([data-topic-view]) :is(#left-menu,#right-menu,#statusbar,#id_panel_right) { visibility:hidden }
      html[data-topic-view] { --td-status:32px }
      html[data-topic-view]:has(#statusbar[style*="display: none"]) { --td-status:0px }
      html[data-topic-view] #viewport-vbox-layout>.middle {
        position:fixed!important; inset:var(--td-view-y) auto auto var(--td-view-x)!important;
        width:var(--td-view-width)!important; height:calc(var(--td-view-height) - var(--td-status))!important;
        padding:0!important; margin:0!important; border:1px solid var(--td-line); overflow:hidden
      }
      html[data-topic-view] #toolbar .box-controls {
        margin-top:var(--td-view-inset)!important;
        height:calc(var(--td-height) - 44px - var(--td-view-inset))!important
      }
      html[data-topic-view] #viewport-vbox-layout>.middle, html[data-topic-view] #statusbar { z-index:971!important }
      html[data-topic-view] #viewport-hbox-layout {
        position:relative!important; inset:auto!important; width:100%!important; height:100%!important; display:flex
      }
      html[data-topic-view] :is(#left-menu,#right-menu,#editor-container) {
        position:relative!important; inset:auto!important; height:100%!important; flex:none
      }
      html[data-topic-view] #editor-container { width:auto!important; flex:1; min-width:0 }
      html[data-topic-view] :is(#left-menu,#right-menu) { max-width:42%; overflow:hidden }
      html[data-topic-view] #statusbar {
        position:fixed!important; left:var(--td-view-x)!important; width:var(--td-view-width)!important;
        top:calc(var(--td-view-y) + var(--td-view-height) - var(--td-status))!important; overflow:hidden
      }
    `;
    doc.head.append(style);
    const toolbar = doc.getElementById('toolbar');
    const controller = win.DE.getController('Toolbar');
    const ribbon = controller.toolbar;
    // The native horizontal layout moves entire command groups to More.
    // Return them once and let only this instance wrap them vertically.
    if (typeof ribbon.moveAllFromMoreButton === 'function') {
      for (const panel of toolbar.querySelectorAll('.box-panels>.panel[data-tab]')) {
        ribbon.moveAllFromMoreButton(panel.dataset.tab);
      }
      ribbon.resizeToolbar = () => {
        const tab = toolbar.querySelector('.box-panels>.panel.active')?.dataset.tab;
        if (tab && ribbon.getMorePanel?.(tab)?.children().length) ribbon.moveAllFromMoreButton(tab);
      };
    }
    for (const slot of toolbar.querySelectorAll('.btn-slot.compactwidth')) slot.classList.remove('compactwidth');
    const addGroups = (tab, sections) => {
      const panel = toolbar.querySelector('.box-panels>.panel[data-tab="' + tab + '"]');
      if (!panel || !data.groups) return;
      const groups = [...panel.children].filter(el => el.classList.contains('group'));
      for (const [index, [key, targets]] of sections.entries()) {
        const items = targets.map(target => panel.querySelector(target)?.closest('.group')).filter(el => groups.includes(el));
        if (!items.length || !data.groups[key]) continue;
        const label = doc.createElement('div');
        label.className = 'td-group-name';
        label.id = 'td-' + tab + '-' + key;
        label.toggleAttribute('data-first', index === 0);
        label.textContent = data.groups[key];
        label.style.order = String(2 * index);
        panel.insertBefore(label, items[0]);
        for (const item of items) {
          item.style.order = String(2 * index + 1);
          item.setAttribute('role', 'group');
          item.setAttribute('aria-labelledby', label.id);
        }
      }
    };
    addGroups('home', [
      ['font', ['#slot-field-fontname']], ['paragraph', ['#slot-btn-markers']],
      ['styles', ['#slot-field-styles']], ['edit', ['#slot-btn-replace']],
    ]);
    addGroups('ins', [
      ['math', ['#slot-btn-insequation']], ['media', ['#slot-btn-instable', '#slot-btn-insshape']],
      ['text', ['#slot-btn-instext', '#slot-btn-controls']],
      ['pages', ['#slot-btn-blankpage', '.slot-comment', '.slot-headerfooter']],
    ]);
    addGroups('draw', [['draw', ['#slot-btn-draw-select']]]);
    addGroups('layout', [
      ['paper', ['#slot-btn-pagemargins']], ['paragraph', ['#slot-spin-ind-left', '#slot-spin-space-before']],
      ['arrange', ['#slot-img-align']], ['background', ['#slot-btn-watermark', '#slot-btn-colorschemas']],
    ]);
    addGroups('view', [
      ['view', ['.slot-field-zoom', '.slot-btn-ftp', '#slot-btn-zoom-100', '#slot-btn-navigation']],
      ['theme', ['#slot-btn-interface-theme']], ['display', ['#slot-chk-toolbar', '#slot-chk-leftmenu', '#slot-chk-rulers']],
    ]);
    // The native View tab controls this document only. Keep its preferences
    // inside this disposable frame, including changes made in the side panels.
    win.Common.localStorage.save = () => {};
    const setTheme = dark => {
      refreshInterface(win, dark);
      // Only the transparent mind-map surface blends its paper with the host.
      win.Common.UI.Themes.setContentTheme(dark ? 'dark' : 'light', true, false);
      editor.asc_setContentDarkMode(dark);
      const paper = doc.getElementById('id_viewer');
      paper.style.filter = dark ? 'brightness(.78) contrast(1.32)' : 'none';
      paper.style.mixBlendMode = dark ? 'lighten' : 'multiply';
    };

    // The host is click-through between the ribbon and the paper. Expose
    // only the live portions of native dropdowns and their nested galleries.
    const overlays = '.dropdown-menu, .asc-window, .tooltip, .modal, .dropdown-submenu > .menu';
    let menuFrame, lastMenus = '';
    const shifts = new WeakMap();
    const popupRect = el => {
      // Combo boxes normally position their menus relative to a scrolling
      // group. Use the same screen space as other native dropdowns instead.
      if (el.matches('#toolbar .combobox>.dropdown-menu, #toolbar .combo-dataview>.dropdown-menu')) {
        const trigger = el.parentElement.getBoundingClientRect();
        if (el.style.position !== 'fixed') el.style.position = 'fixed';
        const left = trigger.left + 'px', top = trigger.bottom + 'px';
        if (el.style.left !== left) el.style.left = left;
        if (el.style.top !== top) el.style.top = top;
      }
      const box = el.getBoundingClientRect();
      if (!el.matches('.dropdown-menu, .tooltip')) return box;
      const [lastX, lastY] = shifts.get(el) || [0, 0];
      const left = box.x - lastX, top = box.y - lastY;
      const parent = el.parentElement?.closest('.dropdown-menu');
      let x = left;
      if (parent && x + box.width > win.innerWidth - 4) x = parent.getBoundingClientRect().left - box.width;
      const dx = Math.max(4, Math.min(x, win.innerWidth - box.width - 4)) - left;
      const dy = Math.max(4, Math.min(top, win.innerHeight - box.height - 4)) - top;
      if (Math.abs(dx - lastX) < .5 && Math.abs(dy - lastY) < .5) return box;
      shifts.set(el, [dx, dy]);
      el.style.translate = dx || dy ? dx + 'px ' + dy + 'px' : '';
      return el.getBoundingClientRect();
    };
    const syncMenus = () => {
      menuFrame = undefined;
      const rects = [];
      for (const el of doc.querySelectorAll(overlays)) {
        if (!el.offsetHeight || win.getComputedStyle(el).visibility === 'hidden') continue;
        const { x, y, width, height } = popupRect(el);
        if (x + width <= 0 || y + height <= 0 || x >= win.innerWidth || y >= win.innerHeight) continue;
        rects.push([x, y, width, height]);
      }
      const next = JSON.stringify(rects);
      if (lastMenus !== next) {
        lastMenus = next;
        port.postMessage({ type: 'topicMenus', rects });
      }
    };
    const scheduleMenus = () => { menuFrame ??= win.requestAnimationFrame(syncMenus); };
    new MutationObserver(changes => {
      if (changes.some(change => change.target.matches?.(overlays + ', .btn-group, .dropdown-submenu, [aria-expanded]')
        || [...change.addedNodes, ...change.removedNodes].some(n => n.matches?.(overlays)))) scheduleMenus();
    }).observe(doc.body, { attributes: true, attributeFilter: ['class', 'style', 'aria-expanded'], childList: true, subtree: true });
    win.addEventListener('resize', scheduleMenus);
    toolbar.querySelector('.box-controls')?.addEventListener('scroll', scheduleMenus);
    doc.addEventListener('pointerdown', () => send('topicPointer'), true);
    const caret = doc.getElementById('id_target_cursor');
    let lastTop, lastLeft, lastHeight, scheduled = false, lastDark, lastZoom, lastPageWidth, lastOffset, lastFrame;
    const viewTab = toolbar.querySelector('.panel[data-tab=view]');
    let viewing = false;
    const syncView = () => {
      const active = !!viewTab?.classList.contains('active') && !toolbar.hasAttribute('data-collapsed');
      if (active !== viewing) port.postMessage({ type: 'topicView', active });
      viewing = active;
    };
    if (viewTab) new MutationObserver(syncView).observe(viewTab, { attributeFilter: ['class'] });
    const nativeSize = new win.ResizeObserver(() => {
      if (topicViewport.documentView) editor.Resize();
    });
    nativeSize.observe(doc.getElementById('editor-container'));
    const resizePaper = (width, height) => {
      // Canvas geometry has its own undo history. In the pinned 10.0 engine,
      // suspend document undo for this synchronous change and recalculate
      // from the start (no new history point to invalidate the first line).
      const history = win.AscCommon?.History;
      const document = editor.wa?.La;
      const separate = typeof history?.ZB === 'function' && typeof history.DA === 'function'
        && typeof document?.g7a === 'function';
      if (separate) history.ZB();
      try {
        if (editor.XYb === false) editor.change_DocSize(height, width);
        else editor.change_DocSize(width, height);
      } finally {
        if (separate) history.DA();
      }
      if (separate) document.g7a(true);
      if (ready) send('changed');
    };
    // Desktop Editors 10.0 exposes the last block's layout in millimetres.
    // Fall back to the native cursor on a runtime without layout metrics.
    const report = () => {
      scheduled = false;
      if (topicViewport.documentView) return;
      const size = editor.asc_getPageSize(0);
      if (!size) return;
      if (editor.getCountPages() > 1 && size.H < 20000 && !composing) {
        resizePaper(size.W, Math.min(20000, size.H * Math.max(2, editor.getCountPages())));
        return measureTopic();
      }
      const bottom = editor.wa?.La?.aa?.at(-1)?.Ta?.at(-1)?.Gb?.ab;
      const origin = editor.wa?.Ec?.dl?.[0]?.zp?.top;
      const offset = topicViewport.offset ?? 0;
      const visibleOffset = Number.isFinite(origin) ? 20 - origin : offset;
      const cursor = caret?.getBoundingClientRect();
      const top = Math.round(((cursor?.top ?? 0) + (cursor?.height ?? 0) / 2 - topicViewport.top + visibleOffset) / topicViewport.zoom);
      const { paperLeft = 0, frameWidth, pageWidth, zoom } = topicViewport;
      const left = cursor && pageWidth ? Math.round((cursor.left - paperLeft - (frameWidth - pageWidth * zoom) / 2) / zoom) : 0;
      const height = Math.round(Number.isFinite(bottom) ? bottom * 96 / 25.4 + 4 : ((cursor?.bottom ?? 0) - topicViewport.top + visibleOffset) / topicViewport.zoom + 6);
      if (Math.abs(visibleOffset - offset) > 1) editor.ViewScrollToY(offset);
      if (height !== lastHeight && height > 0) port.postMessage({ type: 'topicHeight', height });
      if (lastTop === undefined || Math.abs(top - lastTop) > 1 || Math.abs(left - lastLeft) > 1) {
        port.postMessage({ type: 'topicCaret', top, left });
        lastTop = top;
        lastLeft = left;
      }
      lastHeight = height;
    };
    measureTopic = () => {
      if (scheduled) return;
      scheduled = true;
      view().requestAnimationFrame(report);
    };
    updateTopic = () => {
      const { top, zoom, dark, paper, ribbon: span, pageWidth, palette, radius, ribbonHeight } = topicViewport;
      const root = doc.documentElement.style;
      const { ui = 1, dockLeft = 0, dockTop = 0, paperLeft = 0, frameWidth, height } = topicViewport;
      root.setProperty('--td-ui', String(ui));
      root.setProperty('--td-control', topicViewport.controls || '14px');
      root.setProperty('--td-dock-left', dockLeft / ui + 'px');
      root.setProperty('--td-dock-top', dockTop / ui + 'px');
      root.setProperty('--td-paper-left', paperLeft + 'px');
      root.setProperty('--td-paper-width', frameWidth + 'px');
      root.setProperty('--td-paper-height', height + 'px');
      for (const [key, value] of Object.entries(palette ?? {})) root.setProperty('--td-' + key, value);
      root.setProperty('--td-radius', (radius ?? 12) + 'px');
      root.setProperty('--td-height', (ribbonHeight ?? 112) + 'px');
      // Blend the paper inside the frame, leaving the ribbon and popups opaque.
      if (paper) doc.getElementById('id_main_view').style.backgroundColor = paper;
      root.setProperty('--top', top + 'px');
      root.setProperty('--ribbon', (span || 414) + 'px');
      toolbar.toggleAttribute('data-collapsed', !span);
      if (lastDark !== dark) {
        setTheme(dark);
        lastDark = dark;
      }
      // One native instance owns both projections. Never report the full
      // document's scroll, caret or zoom as canvas geometry.
      if (!span && viewing) ribbon.setTab('home');
      const page = topicViewport.documentView;
      const switching = doc.documentElement.hasAttribute('data-topic-view') !== !!page;
      doc.documentElement.toggleAttribute('data-topic-view', !!page);
      if (page) {
        for (const [key, value] of Object.entries(page)) root.setProperty('--td-view-' + key, value + 'px');
        if (switching) {
          editor.asc_SetViewRulers(!!toolbar.querySelector('#slot-chk-rulers [aria-checked=true]'));
          editor.Resize();
          if (doc.getElementById('id_viewer').offsetWidth < pageWidth) editor.zoomFitToWidth();
          else editor.zoom(100);
        }
        return;
      }
      if (switching) {
        lastFrame = lastZoom = lastOffset = undefined;
        if (ribbon.isFolded) controller.onChangeCompactView(null, false, true);
        setTheme(dark);
      }
      if (lastZoom === undefined) editor.asc_SetViewRulers(false);
      if (pageWidth && pageWidth !== lastPageWidth) {
        const size = editor.asc_getPageSize(0);
        const mm = pageWidth * 25.4 / 96;
        if (size && Math.abs(size.W - mm) > .1) resizePaper(mm, size.H);
        lastPageWidth = pageWidth;
      }
      // The viewer remains centered in the same backing canvas across
      // most width changes. Reallocate only when its host actually changes.
      const frame = [frameWidth, height].join('/');
      if (lastFrame !== frame || lastZoom !== zoom) {
        editor.Resize();
        if (lastZoom !== zoom) editor.zoom(100 * zoom);
        lastFrame = frame;
        lastZoom = zoom;
      }
      // Scroll the native drawing surface so distant lines are actually
      // painted. Moving the frame would expose empty pixels past its bitmap.
      const offset = topicViewport.offset ?? 0;
      if (offset !== lastOffset) {
        editor.ViewScrollToY(offset);
        lastOffset = offset;
      }
      measureTopic();
    };
    topicViewport ??= { frameWidth: win.innerWidth, height: win.innerHeight, top: 180, zoom: 1, ribbon: 576, dark: !!data.dark };
    updateTopic();
    if (ribbon.isFolded) controller.onChangeCompactView(null, false, true);
    ribbon.setTab('home');
    doc.querySelector('#tlbtn-insertequation .inner-box-icon')?.setAttribute('aria-keyshortcuts', 'Alt+=');
    if (caret) new MutationObserver(measureTopic).observe(caret, { attributes: true, attributeFilter: ['style'] });
    view().addEventListener('resize', measureTopic);
    view().addEventListener('keyup', event => {
      // The user can scroll away from a stationary caret, then type on
      // that same line. Reveal it even if its vertical position is unchanged.
      if (!event.isComposing && !event.target.closest?.(overlays + ', #toolbar, #equation-container')) lastTop = undefined;
      measureTopic();
    }, true);
    view().addEventListener('wheel', event => {
      if (topicViewport.documentView || event.target.closest?.(overlays + ', #toolbar, #equation-container')) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? view().innerHeight : 1;
      port.postMessage({ type: 'topicWheel', delta: [event.deltaX * unit, event.deltaY * unit] });
    }, { passive: false, capture: true });
    if (!doc.hasFocus()) win.focus();
    editor.asc_enableKeyEvents(true);
    editor.pluginMethod_FocusEditor();
  }

  function open(data) {
    format = data.fileType;
    media = data.media;
    editable = data.mode === 'edit';
    topicBody = data.topicBody === true && editable && format === 'docx';
    if (!types.has(format) || !media || !['edit', 'view'].includes(data.mode)) return send('error');
    syncDocumentTheme(data.dark);
    port.onmessage = ({ data: request }) => {
      try {
        if (request?.type === 'theme' && !topicBody && typeof request.dark === 'boolean') {
          data.dark = request.dark;
          syncDocumentTheme(data.dark);
          return;
        }
        if (topicBody && !data.buffer && request?.type === 'topicSource' && request.buffer instanceof ArrayBuffer) {
          data.buffer = request.buffer;
          media = request.media;
          if (view()?.document.documentElement) view().document.documentElement.inert = false;
          resumeOpen?.();
          resumeOpen = undefined;
          return;
        }
        if (request?.type === 'topicInline' && topicBody && ready && !composing) {
          view().DE.getController('Toolbar').toolbar.setTab('home');
          return;
        }
        if (request?.type === 'topicFocus' && topicBody && ready && !composing) {
          const win = view();
          if (!win.document.hasFocus()) win.focus();
          api().asc_enableKeyEvents(true);
          api().pluginMethod_FocusEditor();
          return;
        }
        if (request?.type === 'resize') { resizeId = request.id; return; }
        if (request?.type === 'readerWidth') {
          let width;
          try { if (ready && format === 'docx' && !topicBody) width = readerWidth(); } catch { /* No live page yet. */ }
          request.reply.postMessage(width);
          return;
        }
        if (request?.type === 'topicViewport' && topicBody) {
          topicViewport = request;
          updateTopic?.();
          return;
        }
        if (request?.type === 'topicAction') {
          try { topicAction(request); } catch {
            clearTimeout(topicInsertion);
            topicInsertion = undefined;
            send('topicActionFailed');
          }
          return;
        }
        if (['selection', 'replace', 'navigate', 'paragraph'].includes(request?.type)) return selection(request);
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
        customization: { autosave: false, plugins: false, macros: false, help: false, uiTheme: themeId(data.dark),
          ...(!topicBody && { layout: { leftMenu: { mode: false }, rightMenu: { mode: false } } }),
          compactHeader: true, compactToolbar: !editable, toolbarHideFileName: true },
      },
      events: {
        onAppReady() {
          try { installDesktop(data); } catch { send('error'); }
        },
        onDocumentReady() {
          if (ready) return;
          if (editable && format === 'pptx') layoutSlideThumbnails();
          if (editable) api().asc_registerCallback('asc_onDocumentChanged', changed);
          ready = true;
          const loaded = () => port.postMessage({ type: 'ready', resizeEscape: true, readerWidth: format === 'docx' && !topicBody });
          if (!topicBody) {
            syncDocumentTheme(data.dark);
            if (editable && format === 'docx') return initializeDocxView(view().document).then(loaded, loaded);
            return loaded();
          }
          bindTopic(data);
          // Load the math font before accepting the first keystroke. Otherwise
          // the next characters can land in the paragraph before the equation.
          const fonts = view().AscCommon?.yI;
          if (fonts?.xud) fonts.xud(['Cambria Math'], loaded);
          else loaded();
        },
        onDocumentStateChange(event) { if (event.data) changed(); },
        onRequestClose() { send('close'); },
        onError() { send('error'); },
      },
    });
    if (topicBody && !data.buffer) {
      document.querySelector('iframe')?.addEventListener('load', () => {
        if (!data.buffer) view().document.documentElement.inert = true;
      }, { once: true });
    }
  }

  window.addEventListener('message', event => {
    if (port || event.data?.type !== 'open' || event.source !== parent || parent !== top || parent === window
      || !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(event.origin)
      || event.ports.length !== 1 || (!(event.data.buffer instanceof ArrayBuffer)
        && !(event.data.topicBody === true && event.data.fileType === 'docx' && event.data.mode === 'edit'))) return;
    port = event.ports[0];
    try { open(event.data); } catch { send('error'); }
  });
  window.addEventListener('pagehide', () => port?.close());
})();
