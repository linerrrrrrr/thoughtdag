import type { ReactNode } from 'react';
import { useLadderLevel } from '../lib/use-map-mode';
import './NodeOverview.css';

/** Overview is wayfinding: a stable name, with a quiet preview only when close. */
interface OverviewProps {
  name: string;
  source?: string;
  preview?: string;
  previewAlways?: boolean;
  icon?: ReactNode;
  action?: ReactNode;
  meta?: string;
  compact?: boolean;
  variant?: 'thought' | 'start' | 'markdown' | 'file' | 'link';
  typeLabel?: string;
  fileTypes?: string[];
}

export default function NodeOverview(props: OverviewProps) {
  const level = useLadderLevel();
  return <NodeOverviewBody {...props} showPreview={!props.compact && (!!props.previewAlways || level === 3)} />;
}

export function NodeOverviewBody({ name, source, preview, icon, action, meta, compact = false, variant = 'thought', typeLabel, fileTypes, showPreview }: OverviewProps & { showPreview: boolean }) {
  const text = preview?.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/[#*`>]/g, '').replace(/\s+/g, ' ').trim();
  return (
    <div className={`node-overview node-overview--${variant}${compact ? ' node-overview--compact' : ''}`} data-node-overview data-type-surface="overview" data-overview-detail={showPreview ? 'preview' : 'name'}>
      <div className="node-overview-caption">
        {((typeLabel && !compact) || !!fileTypes?.length) && <div className="node-overview-identity">
          {!compact && typeLabel && <span>{typeLabel}</span>}
          {fileTypes?.slice(0, compact ? 1 : 3).map(type => <span className="node-file-type" key={type}>{type}</span>)}
        </div>}
        <div className="node-overview-heading">
          {icon && <span className="node-overview-icon" aria-hidden="true">{icon}</span>}
          <div className="node-overview-name" data-tooltip={source || name} data-tooltip-overflow={!source || source === name || undefined} data-node-name>{name}</div>
          {action && <div className="node-overview-action">{action}</div>}
        </div>
      </div>
      {showPreview && text && text !== name && <p className="node-overview-preview" data-node-preview>{text.slice(0, 240)}</p>}
      {showPreview && meta && <div className="node-overview-meta"  >{meta}</div>}
    </div>
  );
}
