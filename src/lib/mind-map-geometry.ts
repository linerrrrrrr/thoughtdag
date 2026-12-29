import type { CSSProperties } from 'react';
import type { MindMapTopicData, ThoughtNode } from '../types';
import { topicStrokeScale } from './canvas-dimensions';

// Layout stays in canvas units. The painted title and contour scale independently.
export const topicInsets = { x: 14, y: 6, minX: 4, maxX: 24, minY: 3, maxY: 12 } as const;
export const topicMinWidth = 84;
export const topicBodyWidth = 344;
export const topicSizes = ['small', 'standard', 'large'] as const;
export const topicShapes = ['rectangle', 'rounded', 'pill'] as const;
export const topicSpacings = ['compact', 'standard', 'relaxed'] as const;

export function topicAppearance(topic: MindMapTopicData) {
  return {
    'data-topic-size': topic.size,
    'data-topic-shape': topic.shape,
    'data-topic-filled': topic.filled || undefined,
    'data-topic-height': topic.canvasHeight ? 'manual' : undefined,
    style: {
      '--topic-canvas-height': topic.canvasHeight ? topic.canvasHeight + 'px' : undefined,
      '--topic-color': topic.color,
      '--topic-stroke-scale': topicStrokeScale,
      '--topic-pad-x': (topic.paddingX ?? topicInsets.x) + 'px',
      '--topic-pad-y': (topic.paddingY ?? topicInsets.y) + 'px',
    } as CSSProperties,
  };
}

// Measure the untransformed text and shell only on content, font or size
// changes. Camera motion never changes these boxes or triggers a graph edit.
export function observeTopicTitle(topic: HTMLElement | null) {
  const text = topic?.querySelector<HTMLElement>('.mind-map-topic-label > span');
  if (!topic || !text) return;
  let innerWidth = 0, innerHeight = 0, width = 0, height = 0;
  const observer = new ResizeObserver(entries => {
    for (const { target, contentRect: box } of entries) {
      if (target === topic) {
        // The content origin gives the symmetric padding. Read both boxes
        // from the observer to avoid synchronous layout on a large import.
        innerWidth = box.width + 2 * box.x;
        innerHeight = box.height + 2 * box.y;
      } else {
        width = box.width;
        height = box.height;
      }
    }
    if (!width || !height || !innerWidth || !innerHeight) return;
    topic.style.setProperty('--topic-label-height', height + 'px');
    // Leave room for the rounded ends and the top and bottom of the stroke.
    const side = topic.hasAttribute('data-body-open') ? 22 : Math.max(6, innerHeight * .2);
    const limit = Math.max(1, Math.min(1.35, (innerWidth - 2 * side) / width, (innerHeight - 4) / height));
    topic.style.setProperty('--topic-title-limit', String(limit));
  });
  observer.observe(topic, { box: 'border-box' });
  observer.observe(text);
  return () => observer.disconnect();
}

// Only initial placement needs an estimate. The browser owns actual wrapping
// and height, including for fallback fonts and mixed CJK/Latin text.
export function topicBox(title: string, root: boolean, topic: MindMapTopicData) {
  const em = (root ? 18 : 16) + (topic.size === 'small' ? -2 : topic.size === 'large' ? 2 : 0);
  const border = root ? 3 : 2;
  const inset = (border + (topic.paddingX ?? topicInsets.x)) * 2;
  let text = 0;
  for (const char of title) text += char.codePointAt(0)! > 255 || /[MWmw@]/.test(char) ? em : em * 0.64;
  const compact = Math.min(360, Math.max(topic.research ? 194 : root ? 120 : 108, Math.ceil(text + inset + 4 + (topic.body ? 24 : 0))));
  const width = topic.body && !topic.bodyFolded ? topic.bodyDocument?.width ?? Math.max(topicBodyWidth, compact) : compact;
  const lines = Math.max(1, Math.ceil(text / (width - inset)));
  return { width, height: Math.round(lines * em * 1.375 + (topic.research || topic.researchMark ? 18 : 0)
    + 2 * (border + (topic.paddingY ?? topicInsets.y))) };
}

export function topicHeight(node: ThoughtNode) {
  return node.measured?.height ?? node.height ??
    topicBox(node.data.question ?? '', !!node.data.mindMap?.layout, node.data.mindMap!).height;
}

// Vertical resize changes both insets by the same amount. A long caption
// always owns its full line boxes, even after the width is reduced.
export function topicPadding(topic: MindMapTopicData, delta: number) {
  return Math.max(topicInsets.minY, Math.min(topicInsets.maxY, (topic.paddingY ?? topicInsets.y) + delta / 2));
}
