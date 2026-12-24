import type { CSSProperties } from 'react';
import type { MindMapTopicData, ThoughtNode } from '../types';

// All distances are canvas units. The camera scales the entire label once.
export const topicInsets = { x: 14, y: 6, minX: 4, maxX: 24, minY: 3, maxY: 12 } as const;
export const topicMinWidth = 84;
export const topicSizes = ['small', 'standard', 'large'] as const;
export const topicShapes = ['rectangle', 'rounded', 'pill'] as const;
export const topicSpacings = ['compact', 'standard', 'relaxed'] as const;

export function topicAppearance(topic: MindMapTopicData) {
  return {
    'data-topic-size': topic.size,
    'data-topic-shape': topic.shape,
    'data-topic-filled': topic.filled || undefined,
    style: {
      '--topic-color': topic.color,
      '--topic-pad-x': (topic.paddingX ?? topicInsets.x) + 'px',
      '--topic-pad-y': (topic.paddingY ?? topicInsets.y) + 'px',
    } as CSSProperties,
  };
}

// Only initial placement needs an estimate. The browser owns actual wrapping
// and height, including for fallback fonts and mixed CJK/Latin text.
export function topicBox(title: string, root: boolean, topic: MindMapTopicData) {
  const em = (root ? 18 : 16) + (topic.size === 'small' ? -2 : topic.size === 'large' ? 2 : 0);
  const border = root ? 3 : 2;
  const inset = (border + (topic.paddingX ?? topicInsets.x)) * 2;
  let text = 0;
  for (const char of title) text += char.codePointAt(0)! > 255 || /[MWmw@]/.test(char) ? em : em * 0.64;
  const width = Math.min(360, Math.max(root ? 120 : 108, Math.ceil(text + inset + 4)));
  const lines = Math.max(1, Math.ceil(text / (width - inset)));
  return { width, height: Math.round(lines * em * 1.375 + 2 * (border + (topic.paddingY ?? topicInsets.y))) };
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
