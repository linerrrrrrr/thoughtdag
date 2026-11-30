// Keep list entries recognizable at any reading detail level without putting
// an entire highlighted passage into every control's accessible name.
export function overviewEntryExcerpt(text:string) {
  const characters = [...text.replace(/\s+/g,' ').trim()];
  return characters.length > 48 ? characters.slice(0,48).join('') + '…' : characters.join('');
}
