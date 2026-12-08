const WORD_XML = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const MATH_XML = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const PACKAGE_RELATIONSHIPS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const STORY_RELATIONSHIPS = new Set([
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/header',
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer',
]);
const EAST_ASIAN_TEXT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const DOCUMENT_PART = 'https://document.invalid/word/document.xml';

export type DocxEngineChoice =
  | { engine: 'standard'; reason: 'default' }
  | { engine: 'legacy'; reason: 'cjk-layout' | 'header-footer-equations' };

function parseXml(xml: string): Document | null {
  try {
    const document = new DOMParser().parseFromString(xml, 'application/xml');
    return document.getElementsByTagName('parsererror').length ? null : document;
  } catch { return null; }
}

function packageTarget(target: string): string | null {
  try {
    const resolved = new URL(target, DOCUMENT_PART);
    if (resolved.origin !== 'https://document.invalid' || resolved.search || resolved.hash) return null;
    const path = decodeURIComponent(resolved.pathname.slice(1));
    if (!path || path.startsWith('/') || path.includes('\\') || path.split('/').includes('..')) return null;
    return path;
  } catch { return null; }
}

/** Choose once, before mounting an editor. Both capability checks share the
 * existing package inspection; no edit, selection or viewport event calls it. */
export async function getDocxEngineChoice(bytes: Uint8Array): Promise<DocxEngineChoice> {
  const { default: JSZip } = await import('jszip');
  const archive = await JSZip.loadAsync(bytes);
  const sources = new Map<string, Promise<string | null>>();
  const documents = new Map<string, Document | null>();
  const source = (path: string) => {
    let pending = sources.get(path);
    if (!pending) {
      pending = archive.file(path)?.async('string') ?? Promise.resolve(null);
      sources.set(path, pending);
    }
    return pending;
  };
  const parsed = (path: string, xml: string) => {
    if (!documents.has(path)) documents.set(path, parseXml(xml));
    return documents.get(path) ?? null;
  };

  // Retain the existing CJK decision, including text split across Word runs.
  const stories = Object.values(archive.files).filter(file =>
    /^word\/(document|header\d+|footer\d+|footnotes|endnotes)\.xml$/.test(file.name));
  for (const story of stories) {
    const xml = await source(story.name);
    if (!xml || !EAST_ASIAN_TEXT.test(xml)) continue;
    const document = parsed(story.name, xml);
    if (!document) continue;
    for (const paragraph of Array.from(document.getElementsByTagNameNS(WORD_XML, 'p'))) {
      const text = Array.from(paragraph.getElementsByTagNameNS(WORD_XML, 't'), run => run.textContent).join('');
      if (text.trim().includes(' ') && EAST_ASIAN_TEXT.test(text)) return { engine: 'legacy', reason: 'cjk-layout' };
    }
  }

  // The worker's native equation writer is body-only. Route documents that
  // contain header/footer math only when the legacy synchronizer and exporter
  // can persist the part. Match the native capture guard; unsupported package
  // representations must not switch renderers without adding edit capability.
  const relationshipsPath = 'word/_rels/document.xml.rels';
  const relationshipsXml = await source(relationshipsPath);
  const relationships = relationshipsXml ? parsed(relationshipsPath, relationshipsXml) : null;
  const root = relationships?.documentElement;
  const parts = new Set<string>();
  const candidates = root?.tagName === 'Relationships' && root.namespaceURI === PACKAGE_RELATIONSHIPS
    ? root.getElementsByTagNameNS(PACKAGE_RELATIONSHIPS, 'Relationship') : [];
  for (const relationship of Array.from(candidates)) {
    if (relationship.tagName !== 'Relationship' || relationship.parentNode !== root
      || !STORY_RELATIONSHIPS.has(relationship.getAttribute('Type') ?? '')
      || relationship.getAttribute('TargetMode')?.toLowerCase() === 'external') continue;
    const target = relationship.getAttribute('Target');
    const path = target ? packageTarget(target) : null;
    if (!target || !path) continue;
    const nativePath = `word/${target.replace(/\\/g, '/').replace(/^(\.\/|\/)+/, '').replace(/^word\//, '')}`;
    const part = /^word\/(header|footer)\d+\.xml$/.exec(path);
    if (nativePath !== path || !part
      || relationship.getAttribute('Type') !== `http://schemas.openxmlformats.org/officeDocument/2006/relationships/${part[1]}`) continue;
    parts.add(path);
  }
  for (const path of parts) {
    const xml = await source(path);
    if (!xml?.includes('oMath')) continue;
    const document = parsed(path, xml);
    if (document && (document.getElementsByTagNameNS(MATH_XML, 'oMath').length
      || document.getElementsByTagNameNS(MATH_XML, 'oMathPara').length)) {
      return { engine: 'legacy', reason: 'header-footer-equations' };
    }
  }
  return { engine: 'standard', reason: 'default' };
}
