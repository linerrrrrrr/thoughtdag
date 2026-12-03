import JSZip from 'jszip';

// Old attachments may carry only native bytes. Inflate just the beginning of
// the document part off the UI thread. Do not parse media, styles or pages.
self.onmessage = async ({ data: content }: MessageEvent<string>) => {
  try {
    const zip = await JSZip.loadAsync(content, { base64: true });
    const part = zip.file('word/document.xml');
    if (!part) throw new Error('Document body unavailable');
    // JSZip exposes ZipObject#internalStream at runtime but omits it from
    // its ZipObject declaration. The stream helper itself is typed upstream.
    const entry = part as JSZip.JSZipObject & { internalStream(type: 'string'): JSZip.JSZipStreamHelper<string> };
    const reader = entry.internalStream('string');
    let prefix = '';
    const finish = () => {
      reader.pause();
      // Return complete text runs only. The UI decodes XML entities as text.
      const runs = prefix.match(/<(?:[\w.-]+:)?t(?:\s[^>]*)?>[^<]*<\/(?:[\w.-]+:)?t\s*>|<\/(?:[\w.-]+:)?p\s*>/g) ?? [];
      const xml = runs.map(run => run.startsWith('</') ? '\n' : run.slice(run.indexOf('>') + 1, run.lastIndexOf('<'))).join('');
      self.postMessage(xml);
      self.close();
    };
    reader.on('data', chunk => {
      prefix += chunk;
      if (prefix.length >= 65536) finish();
    }).on('end', finish).on('error', () => self.postMessage('')).resume();
  } catch {
    self.postMessage('');
  }
};
