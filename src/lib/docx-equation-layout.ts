/** Native equation runs retain an immutable imported OMML tree. Text alone
 * cannot identify their layout: x² and x₂ have the same flattened text.
 * Cache the structural key by tree identity, so unchanged formulas do not
 * serialize again during selection, pagination, or viewport updates. */
type MathRun = { textContent?: string; width?: number; height?: number; ommlJson?: object | null };
type Structure = { xml: string; token: number; layout?: { text: string; width?: number; height?: number; key: string } };
const structuralKeys = new WeakMap<object, Structure>();
const recent = new Map<string, number>();
const MAX_RECENT_BYTES = 2 * 1024 * 1024;
const MAX_RECENT_ENTRIES = 256;
let recentBytes = 0, nextToken = 1;
const absent: Structure = { xml: '', token: 0 };

/** Exact interning makes parent cache keys bounded without hash collisions.
 * A bounded recent set lets equal copied trees share a token. Eviction can
 * only cause an extra cache miss for a later copy, never a stale cache hit. */
function intern(value: string): number {
  const previous = recent.get(value);
  if (previous !== undefined) return previous;
  const token = nextToken++;
  if (value.length * 2 <= MAX_RECENT_BYTES) {
    recent.set(value, token);
    recentBytes += value.length * 2;
    while (recentBytes > MAX_RECENT_BYTES || recent.size > MAX_RECENT_ENTRIES) {
      const oldest = recent.keys().next().value!;
      recent.delete(oldest);
      recentBytes -= oldest.length * 2;
    }
  }
  return token;
}

function structure(tree: object | null | undefined): Structure {
  if (!tree) return absent;
  let key = structuralKeys.get(tree);
  if (key === undefined) {
    const xml = JSON.stringify(tree);
    key = { xml, token: intern(xml) };
    structuralKeys.set(tree, key);
  }
  return key;
}

export function docxEquationLayoutKey(run: MathRun): string {
  const value = structure(run.ommlJson), text = run.textContent ?? '';
  if (value.layout?.text === text && value.layout.width === run.width && value.layout.height === run.height) return value.layout.key;
  const key = `${value.token}:${intern(text)}:${run.width ?? ''}:${run.height ?? ''}`;
  value.layout = { text, width: run.width, height: run.height, key };
  return key;
}

export function docxEquationRunsEqual(a: MathRun, b: MathRun): boolean {
  return a.textContent === b.textContent && a.width === b.width && a.height === b.height
    && (a.ommlJson === b.ommlJson || structure(a.ommlJson).xml === structure(b.ommlJson).xml);
}
