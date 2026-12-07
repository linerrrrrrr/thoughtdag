import LineBreaker from 'linebreak';

const eastAsianText = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

export function hasEastAsianText(text: string) {
  return eastAsianText.test(text);
}

/** Add Unicode break opportunities inside the layout engine's existing
 * space-delimited units. Preserve the source strings and UTF-16 offsets. */
export function docxLineUnits(segment: string) {
  const words = segment.split(' ');
  let lastWord = words.length - 1;
  while (lastWord >= 0 && words[lastWord] === '') lastWord--;
  const breaks = new Set<number>();
  if (hasEastAsianText(segment)) {
    const iterator = new LineBreaker(segment);
    for (let boundary = iterator.nextBreak(); boundary; boundary = iterator.nextBreak()) {
      breaks.add(boundary.position);
    }
  }
  const units: { text: string; delimiterSpace: boolean }[] = [];
  let offset = 0;
  for (const [index, word] of words.entries()) {
    let start = 0;
    for (let end = 1; end < word.length; end++) {
      if (breaks.has(offset + end)) {
        units.push({ text: word.slice(start, end), delimiterSpace: false });
        start = end;
      }
    }
    units.push({ text: word.slice(start), delimiterSpace: index < lastWord && word !== '' });
    offset += word.length + 1;
  }
  return units;
}
