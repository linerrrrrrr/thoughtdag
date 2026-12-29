import type { XYPosition } from '@xyflow/react';
import { fmt, t } from '../i18n';
import { useStore } from '../store';
import { useCanvasGeometry } from './canvas-geometry-session';
import { topicLinkTargets, type TopicLinkResult } from './mind-map-links';
import { uiScale } from './ui-scale';

function shortName(title: string) {
  const chars = Array.from(title.replace(/\s+/g, ' ').trim());
  return chars.length <= 18 ? chars.join('') : chars.slice(0, 17).join('…') + '…';
}

export function topicLinkText(plan: TopicLinkResult, drop = false) {
  if ('error' in plan) return t(`map.${plan.error}`);
  const parent = shortName(plan.target.data.question);
  if (plan.action === 'associate') return plan.target.data.mindMap
    ? fmt(t('map.associatePrompt'), { name: parent }) : t('map.materialPrompt');
  const name = shortName(plan.source.data.question);
  if (!plan.previous) return fmt(t('map.mergePrompt'), { name, parent });
  if (drop) return fmt(t('map.dropParent'), { parent });
  const previous = useStore.getState().nodes.find(node => node.id === plan.previous!.source);
  return fmt(t('map.changePrompt'), { name, parent, previous: shortName(previous?.data.question ?? '') });
}

export const overTools = '[data-selection-properties],[data-selection-menu],.react-flow__panel,[data-canvas-header],'
  + '.react-flow__node-toolbar,[data-queue-owner],[data-selection-toolbar],.react-flow__minimap,[data-top-toolbar],.canvas-tool-panel';

/** A drop cancels the move preview before making the single structural edit. */
export function createTopicDrop(id: string) {
  const running = useCanvasGeometry.getState().session;
  if (!running || running.kind !== 'move' || !running.members.has(id)) return;
  const { nodes, edges } = useStore.getState();
  const check = topicLinkTargets(nodes, edges, id, 'reparent');
  const { root, members } = running;
  let current: HTMLElement | undefined;
  let hint: HTMLDivElement | undefined;
  const clear = () => {
    current?.removeAttribute('data-topic-drop');
    current = undefined;
    hint?.remove();
    hint = undefined;
  };
  function hit(p: XYPosition) {
    for (const raw of document.elementsFromPoint(p.x, p.y)) {
      if (!root.contains(raw) || raw.closest(overTools)) break;
      const card = raw.closest<HTMLElement>('.react-flow__node[data-id]');
      if (!card || members.has(card.dataset.id!)) continue;
      // Only look through the carried subtree. Never reparent through a
      // different foreground card, or through another topic's resize edge.
      const el = raw.closest<HTMLElement>('[data-mindmap-topic]');
      if (!el) return;
      const rect = el.getBoundingClientRect();
      return p.x > rect.left + 4 && p.x < rect.right - 4 && p.y > rect.top + 3 && p.y < rect.bottom - 3 ? el : undefined;
    }
  }
  return {
    clear,
    update(event: Pick<MouseEvent, 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>, p: XYPosition) {
      const element = useCanvasGeometry.getState().session === running && !event.ctrlKey && !event.metaKey
        && !event.altKey && !event.shiftKey ? hit(p) : undefined;
      if (element !== current) {
        clear();
        if (!element) return;
        current = element;
        const plan = check(element.dataset.nodeId!);
        current.dataset.topicDrop = 'error' in plan ? 'blocked' : 'ready';
        hint = document.createElement('div');
        hint.className = 'topic-drop-hint text-control';
        hint.dataset.typeSurface = 'canvas-screen-tools';
        hint.dataset.exportOmit = 'edit';
        hint.setAttribute('role', 'status');
        hint.textContent = topicLinkText(plan, true);
        root.append(hint);
      }
      if (!hint) return;
      const bounds = root.getBoundingClientRect(), rect = hint.getBoundingClientRect();
      const left = Math.max(8, Math.min(p.x - bounds.left + 18, bounds.width - rect.width - 8));
      const top = Math.max(8, p.y + rect.height + 28 < bounds.bottom ? p.y - bounds.top + 18 : p.y - bounds.top - rect.height - 16);
      hint.style.transform = `translate(${left / uiScale()}px,${top / uiScale()}px)`;
      return current?.dataset.nodeId;
    },
  };
}
