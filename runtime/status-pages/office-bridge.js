// This page and the nested editor live on the isolated asset origin. Only the
// application which created this frame owns the other end of the channel.
(() => {
  'use strict';
  window.OO_FILE_STREAM_ONLY = true;
  let port, editor, source, pending;
  let ready = false;
  const send = type => port.postMessage({ type });
  const child = () => document.querySelector('iframe')?.contentWindow;
  const error = () => { pending = undefined; send('error'); };

  function open({ buffer, title, lang, mode }) {
    const editable = mode === 'edit';
    source = URL.createObjectURL(new Blob([buffer], {
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    }));
    const changed = () => { if (editable && ready) send('changed'); };
    editor = new window.DocsAPI.DocEditor('editor', {
      documentType: 'word', width: '100%', height: '100%',
      document: {
        key: crypto.randomUUID(), fileType: 'docx', title, url: source, directUrl: source,
        permissions: { edit: editable, review: editable, comment: editable, download: true, print: false },
      },
      editorConfig: {
        mode, lang, user: { id: 'local', name: 'ThoughtDAG' },
        customization: {
          autosave: false, plugins: false, macros: false, help: false,
          review: { reviewDisplay: editable ? 'markup' : 'final' },
        },
      },
      events: {
        onDocumentReady() {
          if (ready) return;
          const view = child();
          view.OO_FILE_STREAM_ONLY = true;
          if (editable) {
            const api = view.Asc?.editor || view.editor;
            // The public modified flag can stay true across several edits.
            // Track later changes even after the first draft was assembled.
            api?.asc_registerCallback('asc_onDocumentChanged', changed);
            view.addEventListener('keydown', event => {
              if (!event.isTrusted || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey
                || event.isComposing || event.keyCode === 229 || event.code !== 'KeyS') return;
              event.preventDefault();
              event.stopImmediatePropagation();
              send('save');
            }, true);
            view.addEventListener('click', event => {
              if (!event.isTrusted || !event.target.closest?.('#fm-btn-save, #slot-btn-save, [data-layout-name="header-save"]')) return;
              event.preventDefault();
              event.stopImmediatePropagation();
              send('save');
            }, true);
          }
          ready = true;
          send('ready');
        },
        onDocumentStateChange(event) { if (event.data) changed(); },
        onDownloadAs() {},
        onRequestClose() { send('close'); },
        onError: error,
      },
    });
  }

  window.addEventListener('message', event => {
    const data = event.data;
    if (data?.type === 'open' && !port && event.source === parent && parent === top && parent !== window
      && /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(event.origin)
      && event.ports.length === 1 && data.buffer instanceof ArrayBuffer) {
      port = event.ports[0];
      port.onmessage = ({ data: request }) => {
        // The SDK stream has no request id. Keep the first slot until its
        // stream arrives, even when the caller has already timed out.
        if (request?.type !== 'export' || !ready || pending || !['docx', 'pdf'].includes(request.format)) return send('error');
        pending = request;
        try { editor.downloadAs(request.format); } catch { error(); }
      };
      try { open(data); } catch { error(); }
      return;
    }
    // Unsolicited download and autosave streams have no commit authority.
    if (!pending || event.source !== child() || event.origin !== location.origin
      || data?.type !== 'onlyoffice-file-stream' || data.fileType !== pending.format
      || !(data.buffer instanceof ArrayBuffer)) return;
    port.postMessage({ type: 'result', id: pending.id, buffer: data.buffer }, [data.buffer]);
    pending = undefined;
  });
  window.addEventListener('pagehide', () => {
    if (source) URL.revokeObjectURL(source);
    port?.close();
  });
})();
