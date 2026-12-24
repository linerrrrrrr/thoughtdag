import { useId } from 'react';
import { EDGE_RELATIONS, type EdgeEditSettings } from '../lib/edge-edit';
import { useT } from '../i18n';

const routes = [
  { value: 'curve', label: 'edgeEditor.routeCurve', path: 'M8 25 C30 25 30 7 52 7' },
  { value: 'orthogonal', label: 'edgeEditor.routeOrthogonal', path: 'M8 25 H25 Q30 25 30 20 V12 Q30 7 35 7 H52' },
] as const;

type Relation = EdgeEditSettings['relation'];
const relationCopy = {
  continue: ['edgeEditor.continue', 'edgeEditor.continueHint'],
  reference: ['edgeEditor.reference', 'edgeEditor.referenceHint'],
  association: ['edgeEditor.association', 'edgeEditor.associationHint'],
  bidirectional: ['edgeEditor.bidirectional', 'edgeEditor.bidirectionalHint'],
  chapter: ['edgeEditor.chapter', 'edgeEditor.chapterHint'],
  excerpt: ['edgeEditor.excerpt', 'edgeEditor.excerptHint'],
} as const;

export function EdgeRelationOptions({ value, choices = EDGE_RELATIONS, rangeKind,
  canContinue = true, batch = false, onChange }: {
  value: Relation | '';
  choices?: readonly Relation[];
  rangeKind?: 'chapter' | 'excerpt';
  canContinue?: boolean;
  batch?: boolean;
  onChange: (value: Relation) => void;
}) {
  const t = useT();
  const name = useId();
  return <div className="edge-inspector-relations">
    {choices.map(relation => {
      const [label, hint] = relationCopy[rangeKind && relation === 'reference' ? rangeKind : relation];
      const disabled = relation === 'continue' && !canContinue;
      return <label key={relation} className="edge-inspector-relation"
        data-selected={value === relation} data-disabled={disabled}>
        <input type="radio" name={name} value={relation} checked={value === relation} disabled={disabled}
          data-connection-relation={relation} data-edge-relation={batch ? undefined : relation} data-batch-edge-relation={batch ? relation : undefined}
          onChange={() => onChange(relation)} />
        <span><strong>{t(label)}</strong><span className="edge-inspector-relation-hint">{t(hint)}</span></span>
      </label>;
    })}
  </div>;
}

export function EdgeRouteOptions({ value, batch = false, onChange }: {
  value: 'curve' | 'orthogonal' | '';
  batch?: boolean;
  onChange: (value: 'curve' | 'orthogonal') => void;
}) {
  const t = useT();
  return <div className="edge-inspector-routes" role="group" aria-label={t('edgeEditor.route')}>
    {routes.map(({ value: route, label, path }) => <button type="button" key={route}
      data-connection-route={route} data-edge-route={batch ? undefined : route} data-batch-edge-route={batch ? route : undefined}
      aria-pressed={value === route} onClick={() => onChange(route)}>
      <svg width="60" height="32" viewBox="0 0 60 32" fill="none" aria-hidden="true">
        <path d={path} stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="8" cy="25" r="2.5" fill="currentColor" /><circle cx="52" cy="7" r="2.5" fill="currentColor" />
      </svg><span>{t(label)}</span>
    </button>)}
  </div>;
}
