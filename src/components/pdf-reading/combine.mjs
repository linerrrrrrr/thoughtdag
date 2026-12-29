// Reduce one or more full journal streams. Keep time, navigation and passage counts separate.
// Input entries are [indexedDBKey, value]. Supply the preceding selection if a query starts mid-pass.
export function combine(entries) {
  const passes = new Map(),
    contacts = [],
    rests = [],
    navigation = [],
    regions = [],
    revisits = [];
  // Buffered writes and stored events can interleave. Apply revisions in journal order.
  const compare = ([a], [b]) => a[1] - b[1] || (a[2] === b[2] ? a[3] - b[3] : a[2] < b[2] ? -1 : 1);
  const ordered = entries.some((entry, i) => i && compare(entries[i - 1], entry) > 0) ? [...entries].sort(compare) : entries;
  const merge = (spans) => {
    const out = [];
    for (const s of [...spans].sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
      const old = out.at(-1);
      if (s[1] != null && old?.[1] != null && old[0] === s[0] && old[2] >= s[1]) old[2] = Math.max(old[2], s[2]);
      else out.push([...s]);
    }
    return out;
  };
  for (const [[book, at, session, seq], raw] of ordered) {
    const { kind, pass } = raw;
    const identity = pass && JSON.stringify([book, session, pass]);
    const data = { ...raw, book, at, session, seq };
    const prev = identity && passes.get(identity);
    if (kind === 'navigate') {
      navigation.push(data);
      continue;
    }
    if (kind === 'region') {
      regions.push(data);
      continue;
    }
    if (kind === 'revisit') {
      revisits.push(data);
      continue;
    }
    if (kind === 'inferred') {
      rests.push(data);
      continue;
    }
    if (kind === 'annotate') {
      if (prev) prev.annotated = true;
      continue;
    }
    if (['frame', 'tip', 'after', 'wave-rest', 'viewport'].includes(kind)) {
      // An after-selection pause is attached to the extent at that moment, not the final edit.
      rests.push({ ...data, spans: raw.spans ?? prev?.spans ?? [] });
      continue;
    }
    if (!['drag', 'pen', 'select', 'advance'].includes(kind)) continue;
    if (!prev) {
      const entry = { ...data, spans: merge(raw.spans || []), annotated: kind === 'pen' };
      contacts.push(entry);
      if (identity) passes.set(identity, entry);
    } else if (kind === 'advance' && prev.kind === 'advance') {
      prev.spans = merge([...prev.spans, ...raw.spans]);
      prev.ms += raw.ms;
      prev.n += raw.n;
      prev.to = raw.to;
      prev.part = raw.part;
    } else if (kind === 'select' && prev.kind === 'select') {
      prev.spans = merge(raw.spans);
      prev.updatedAt = at;
    }
  }
  return { contacts, rests, navigation, regions, revisits };
}
