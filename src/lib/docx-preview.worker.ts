import JSZip from 'jszip';

const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function decodeText(xml: string) {
  return xml.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);/gi, (_match, name: string) => {
    if (name[0] !== '#') return entities[name];
    const point = name[1] === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return String.fromCodePoint(point);
  });
}

// Read only the document XML. A cold editing card uses an excerpt; a frozen
// reader needs all paragraphs, without loading media, styles or the editor.
self.onmessage = async ({ data: { content, full, savedText } }: MessageEvent<{ content: string; full?: boolean; savedText?: string }>) => {
  try {
    if (savedText !== undefined) {
      const [{ readDocxTableProjection }, { decodeBytes }] = await Promise.all([
        import('./docx-preview-tables'), import('./attachment-vault'),
      ]);
      const bytes = decodeBytes(content);
      const { text, tables } = await readDocxTableProjection(bytes.buffer);
      self.postMessage(text === savedText ? tables : null);
      self.close();
      return;
    }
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
      const runs = prefix.match(/<(?:[\w.-]+:)?t(?:\s[^>]*)?>[^<]*<\/(?:[\w.-]+:)?t\s*>|<\/(?:[\w.-]+:)?p\s*>|<(?:[\w.-]+:)?(?:tab|br|cr)\b[^>]*\/>/g) ?? [];
      const text = runs.map(run => {
        if (run.startsWith('</')) return '\n';
        if (run.endsWith('/>')) return /(?:^<|:)tab\b/.test(run) ? '\t' : '\n';
        return decodeText(run.slice(run.indexOf('>') + 1, run.lastIndexOf('<')));
      }).join('');
      self.postMessage(text);
      self.close();
    };
    reader.on('data', chunk => {
      prefix += chunk;
      if (!full && prefix.length >= 65536) finish();
    }).on('end', finish).on('error', () => self.postMessage(null)).resume();
  } catch {
    self.postMessage(null);
  }
};
