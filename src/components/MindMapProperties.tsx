import { Check, FoldVertical, Minus, Plus, RotateCcw, Scan, UnfoldVertical, Unlink2 } from 'lucide-react';
import { fmt, useT } from '../i18n';
import type { MindMapTopicData, ThoughtNode } from '../types';
import { useStore } from '../store';
import { arrangeTopics, detachTopic, foldTopic, foldTopicBody, formatTopics, useTopicEdit } from '../lib/mind-map';
import { mindMapBranchIds, mindMapIndex, mindMapRootId } from '../lib/mind-map-layout';
import { topicInsets, topicShapes, topicSizes, topicSpacings } from '../lib/mind-map-geometry';
import { MIND_MAP_COLORS } from '../lib/mind-map-colors';
import './MindMapProperties.css';

const colorNames = ['map.blue', 'map.purple', 'map.rose', 'map.orange', 'map.teal', 'map.slate'] as const;
const directions = ['left', 'both', 'right'] as const;

export function TopicOptions<T extends string>({ label, values, current, name, choose }: {
  label: string; values: readonly T[]; current?: T; name: (value: T) => string; choose: (value: T) => void;
}) {
  const t = useT();
  return <div className="topic-property-row">
    <span>{label}{!current && <span className="block text-meta">{t('format.mixed')}</span>}</span>
    <div className="topic-choices" role="group" aria-label={label}>
      {values.map(value => <button type="button" key={value} data-topic-choice={value}
        aria-pressed={current === value} onClick={() => choose(value)}>{name(value)}</button>)}
    </div>
  </div>;
}

export function TopicInset({ axis, topics, ids }: {
  axis: 'paddingX' | 'paddingY'; topics: MindMapTopicData[]; ids: string[];
}) {
  const t = useT();
  const horizontal = axis === 'paddingX';
  const label = t(`map.${axis}`);
  const fallback = horizontal ? topicInsets.x : topicInsets.y;
  const values = topics.map(topic => topic[axis] ?? fallback);
  const low = Math.min(...values), high = Math.max(...values);
  const step = (delta: number) => {
    const min = horizontal ? topicInsets.minX : topicInsets.minY;
    const max = horizontal ? topicInsets.maxX : topicInsets.maxY;
    const disabled = delta < 0 ? high <= min : low >= max;
    const Icon = delta < 0 ? Minus : Plus;
    const hint = fmt(t(delta < 0 ? 'format.decrease' : 'format.increase'), { field: label });
    return <button type="button" aria-label={hint} data-tooltip={hint} disabled={disabled}
      onClick={() => formatTopics(ids, topic => ({ [axis]: Math.min(max, Math.max(min, (topic[axis] ?? fallback) + delta)) }))}>
      <Icon size={14} aria-hidden="true" />
    </button>;
  };
  return <div role="group" aria-label={label} data-topic-inset={axis}>
    <span>{label}</span>
    <div className="topic-stepper">
      {step(-1)}
      <output className="tabular-nums">{low === high ? `${Number(low.toFixed(1))} px` : t('format.mixed')}</output>
      {step(1)}
    </div>
  </div>;
}

/** Topic-specific settings share the inspector's selection, focus and scroll boundary. */
export default function MindMapProperties({ nodes }: { nodes: ThoughtNode[] }) {
  const t = useT();
  const single = nodes.length === 1 ? nodes[0] : undefined;
  const branch = useStore(s => !!single && mindMapIndex(s.edges).parent.has(single.id));
  const root = useStore(s => {
    if (!single || !branch) return single?.data.mindMap;
    const id = mindMapRootId(s.edges, single.id);
    return s.nodes.find(n => n.id === id)?.data.mindMap;
  });
  const hasChildren = useStore(s => !!single && mindMapIndex(s.edges).children.has(single.id));
  const bodyAction = useStore(s => {
    if (!single || branch) return;
    const tree = mindMapBranchIds(s.edges, single.id);
    const bodies = s.nodes.filter(n => n.data.mindMap?.body && tree.has(n.id));
    if (bodies.length) return bodies.some(n => !n.data.mindMap!.bodyFolded) ? 'collapse' : 'expand';
  });
  const ids = nodes.map(n => n.id);
  const topics = nodes.map(n => n.data.mindMap!);
  const first = topics[0];
  const common = <T,>(read: (topic: MindMapTopicData) => T) => {
    const value = read(first);
    return topics.every(topic => read(topic) === value) ? value : undefined;
  };
  const color = common(topic => topic.color.toUpperCase());
  const filled = common(topic => !!topic.filled);
  const Fold = first.folded ? UnfoldVertical : FoldVertical;
  const reset = t('map.resetInsets');
  return <div className="topic-properties" data-mindmap-properties>
    <section className="px-4 py-3 space-y-3 border-t border-line">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-title font-semibold text-ink">{single ? t(branch ? 'map.branch' : 'map.root') : t('map.style')}</h3>
        <button type="button" className="topic-property-action" aria-pressed={filled ?? 'mixed'}
          onClick={() => formatTopics(ids, { filled: !filled })}>
          {filled && <Check size={14} aria-hidden="true" />}
          {filled === undefined && <Minus size={14} aria-hidden="true" />}{t('map.fill')}
        </button>
      </div>
      <div className="topic-property-row">
        <span>{t('map.color')}{!color && <span className="block text-meta">{t('format.mixed')}</span>}</span>
        <div className="topic-palette" role="group" aria-label={t('map.color')}>
          {MIND_MAP_COLORS.map((item, i) => <button type="button" key={item} data-topic-color={item}
            aria-pressed={color === item} aria-label={t(colorNames[i])} data-tooltip={t(colorNames[i])}
            onClick={() => formatTopics(ids, { color: item })}>
            <span style={{ backgroundColor: item }}>{color === item && <Check size={14} strokeWidth={2.5} aria-hidden="true" />}</span>
          </button>)}
        </div>
      </div>
      <TopicOptions label={t('map.shape')} values={topicShapes} current={common(topic => topic.shape ?? 'rounded')}
        name={value => t(`map.${value}`)} choose={shape => formatTopics(ids, { shape })} />
      <TopicOptions label={t('map.size')} values={topicSizes} current={common(topic => topic.size ?? 'standard')}
        name={value => t(`map.${value}`)} choose={size => formatTopics(ids, { size })} />
    </section>
    <section className="px-4 py-3 space-y-2 border-t border-line">
      <div className="flex justify-between items-center">
        <h3 className="text-title font-semibold text-ink">{t('map.insets')}</h3>
        <button className="topic-property-action" type="button" aria-label={reset} data-tooltip={reset}
          onClick={() => formatTopics(ids, { paddingX: topicInsets.x, paddingY: topicInsets.y })}>
          <RotateCcw size={15} aria-hidden="true" />
        </button>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <TopicInset axis="paddingY" topics={topics} ids={ids} />
        <TopicInset axis="paddingX" topics={topics} ids={ids} />
      </div>
    </section>
    {single && root && <section className="px-4 py-3 space-y-3 border-t border-line" data-topic-arrangement>
      <div className="flex items-center justify-between">
        <h3 className="text-title font-semibold text-ink">{t('map.layout')}</h3>
        <button type="button" className="topic-property-action" data-topic-fit-map
          aria-label={t('map.fitMap')} data-tooltip={t('map.fitMap')}
          onClick={() => useTopicEdit.setState({ fitRoot: { id: mindMapRootId(useStore.getState().edges, single.id), enlarge: true } })}>
          <Scan size={16} aria-hidden="true" />
        </button>
      </div>
      <TopicOptions label={t('map.direction')} values={directions} current={root.layout ?? 'right'}
        name={value => t(`map.${value}`)} choose={mode => arrangeTopics(single.id, mode)} />
      <TopicOptions label={t('map.spacing')} values={topicSpacings} current={root.spacing ?? 'standard'}
        name={value => t(`canvasLayout.${value}`)} choose={spacing => arrangeTopics(single.id, root.layout ?? 'right', spacing)} />
      {bodyAction && <button type="button" data-topic-bodies className="topic-property-action"
        onClick={() => foldTopicBody(single.id, bodyAction === 'collapse', true)}>
        {t(bodyAction === 'collapse' ? 'map.collapseBodies' : 'map.expandBodies')}
      </button>}
    </section>}
    {single && (hasChildren || branch) && <div className="flex flex-wrap gap-1 px-2 py-2 border-t border-line">
      {hasChildren && <button type="button" className="topic-property-action" onClick={() => foldTopic(single.id)}>
        <Fold size={15} aria-hidden="true" />{t(first.folded ? 'map.expand' : 'map.collapse')}
      </button>}
      {branch && <button type="button" className="topic-property-action" onClick={() => detachTopic(single.id)}>
        <Unlink2 size={15} aria-hidden="true" />{t('map.detach')}
      </button>}
    </div>}
  </div>;
}
