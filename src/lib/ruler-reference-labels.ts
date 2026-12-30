import { fmt, type MessageKey } from '../i18n';
import type { OverviewRulerMark } from './overview-ruler';
import type { RulerStack } from './ruler-branches';

type Translate = (key: MessageKey) => string;

export function referenceSummary(entries: RulerStack, t: Translate) {
  const headings = entries.reduce((n, m) => n + Number(!!m.chapter), 0);
  const highlights = entries.length - headings;
  const page = entries[0]?.page;
  return [
    page && entries.every(m => m.page === page) && fmt(t('pdfDocument.page'), { page }),
    headings && fmt(t(headings === 1 ? 'rulerRefs.headingOne' : 'rulerRefs.headingCount'), { n: headings }),
    highlights && fmt(t(highlights === 1 ? 'rulerRefs.highlightOne' : 'rulerRefs.highlightCount'), { n: highlights }),
  ].filter(Boolean).join(' · ');
}

export function passageLabel(mark: OverviewRulerMark, number: string, t: Translate) {
  if (!mark.chapter) return fmt(t('rulerRefs.highlight'), { n: number });
  if (mark.chapter.kind === 'chapter') return fmt(t('rulerRefs.chapter'), { n: number });
  const [chapter, section] = number.split('.');
  return section ? [fmt(t('rulerRefs.chapter'), { n: chapter }), fmt(t('rulerRefs.section'), { n: section })].join(' · ')
    : fmt(t('rulerRefs.section'), { n: number });
}
