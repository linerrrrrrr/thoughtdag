const WORD_XML = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const EAST_ASIAN_TEXT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/** Detect the text that needs the Unicode-aware native layout, including
 * paragraphs whose characters and spaces belong to different formatted runs. */
export async function needsDocxCjkLayout(bytes: Uint8Array) {
  const { default: JSZip } = await import('jszip');
  const archive = await JSZip.loadAsync(bytes);
  const stories = Object.values(archive.files).filter(file =>
    /^word\/(document|header\d+|footer\d+|footnotes|endnotes)\.xml$/.test(file.name));
  for (const story of stories) {
    const xml = await story.async('string');
    if (!EAST_ASIAN_TEXT.test(xml)) continue;
    const document = new DOMParser().parseFromString(xml, 'application/xml');
    for (const paragraph of document.getElementsByTagNameNS(WORD_XML, 'p')) {
      const text = Array.from(paragraph.getElementsByTagNameNS(WORD_XML, 't'), run => run.textContent).join('');
      if (text.trim().includes(' ') && EAST_ASIAN_TEXT.test(text)) return true;
    }
  }
  return false;
}
