type TokenPart = { key: 'question' | 'answer' | 'tool' | 'think'; value: number };

// A divider would obscure a very short segment at small canvas scales.
const MIN_DIVIDED_SHARE = 0.025;

export function nodeTokenBarStyle(parts: readonly TokenPart[]) {
  const visible = parts.filter(part => part.value > 0);
  const total = visible.reduce((sum, part) => sum + part.value, 0);
  const colors: string[] = [];
  const dividers: string[] = [];
  let offset = 0;

  // One continuous fill keeps the outer contour uniform. Overlay thin lines
  // at the exact color stops without subtracting any width from the data.
  for (const [i, part] of visible.entries()) {
    const start = offset / total * 100;
    offset += part.value;
    const end = offset / total * 100;
    colors.push(`var(--node-usage-${part.key}) ${start}% ${end}%`);

    const next = visible[i + 1];
    if (!next || Math.min(part.value, next.value) / total < MIN_DIVIDED_SHARE) continue;
    const left = `calc(${end}% - var(--token-divider-half))`;
    const right = `calc(${end}% + var(--token-divider-half))`;
    dividers.push(`transparent ${left}, var(--token-divider) ${left} ${right}, transparent ${right}`);
  }

  return {
    backgroundImage: colors.length ? `linear-gradient(to right, ${colors.join(', ')})` : undefined,
    '--token-dividers': dividers.length ? `linear-gradient(to right, ${dividers.join(', ')})` : undefined,
  };
}
