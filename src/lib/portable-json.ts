/** JSON can represent a canvas larger than the renderer's single-string limit.
 * Keep each large string on a separate line. This is still ordinary JSON, so
 * smaller files remain readable with JSON.parse and by older versions. */
const separateAt = 4 * 1024 * 1024;

export function portableJson(value: unknown): string | Blob {
  const sections: string[] = [];
  const prefix = 'data-' + crypto.randomUUID() + '-';
  const body = JSON.stringify(value, (_, item) => {
    if (typeof item !== 'string' || item.length < separateAt) return item;
    return prefix + sections.push(item);
  });
  if (!sections.length) return body;
  const output: BlobPart[] = [];
  let pos = 0;
  for (const part of body.matchAll(new RegExp('"' + prefix + '(\\d+)"', 'g'))) {
    const section = sections[Number(part[1]) - 1];
    output.push(body.slice(pos, part.index), '\n', new Blob([JSON.stringify(section)]), '\n');
    pos = part.index + part[0].length;
  }
  output.push(body.slice(pos));
  return new Blob(output, { type: 'application/json' });
}

export async function readPortableJson(file: Blob): Promise<unknown> {
  if (file.size < separateAt) return JSON.parse((await file.text()).replace(/^\uFEFF/, ''));
  const prefix = 'part-' + crypto.randomUUID() + '-';
  const sections = new Map<string, string>();
  const body: string[] = [];
  const add = (line: string) => {
    if (line.length > separateAt && line.startsWith('"') && line.endsWith('"')) {
      // A third-party pretty printer may also put an object member on a line.
      let text: unknown;
      try { text = JSON.parse(line); } catch { /* Keep the original line. */ }
      if (typeof text === 'string') {
        const key = prefix + sections.size;
        sections.set(key, text);
        body.push(JSON.stringify(key));
        return;
      }
    }
    body.push(line);
  };
  const reader = file.stream().pipeThrough(new TextDecoderStream()).getReader();
  const fragments: string[] = [];
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      let start = 0;
      for (let end = value.indexOf('\n'); end >= 0; end = value.indexOf('\n', start)) {
        fragments.push(value.slice(start, end));
        add(fragments.join(''));
        fragments.length = 0;
        start = end + 1;
      }
      fragments.push(value.slice(start));
    }
    add(fragments.join(''));
  } finally {
    reader.releaseLock();
  }
  const text = body.join('\n');
  return sections.size ? JSON.parse(text, (_, item) =>
    typeof item === 'string' && item.startsWith(prefix) ? sections.get(item) ?? item : item) : JSON.parse(text);
}
