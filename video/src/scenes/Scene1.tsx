import React from 'react';
import { SceneShell } from '../SceneShell';
import type { Lang } from '../lang';

/** Scene 1 — 摘录原文，保留出处 (6.5 s @ 30 fps). */
export const SCENE1_DURATION = 195;

const T = {
  zh: { title: '摘录原文，保留出处', sub: '点击摘录上的页码，回到原文' },
  en: { title: 'Clip a passage to the canvas', sub: 'Click the page number to return to the source' },
};

export const Scene1: React.FC<{ lang?: Lang }> = ({ lang = 'zh' }) => (
  <SceneShell
    duration={SCENE1_DURATION}
    footage={`scene1-${lang}.mp4`}
    startFrom={20}
    title={T[lang].title}
    sub={T[lang].sub}
    left={[
      { kind: 'seal', icon: '📖', color: '#3f8fa8' },
      { kind: 'drop' },
      { kind: 'chip', label: 'p.1' },
    ]}
    right={[{ kind: 'seal', icon: '📎', color: '#6B5CE7' }]}
  />
);
