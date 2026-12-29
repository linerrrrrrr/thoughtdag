import type { ReactNode } from 'react';
import './NodeOverview.css';

/** The caller has already resolved automatic zoom and detail locks to one tier. */
interface OverviewProps {
  name: string;
  source?: string;
  preview?: string;
  icon?: ReactNode;
  action?: ReactNode;
  meta?: string;
  compact?: boolean;
  variant?: 'thought' | 'start' | 'markdown' | 'file' | 'link';
  typeLabel?: string;
  fileTypes?: string[];
}

export default function NodeOverview({ preview, ...props }: OverviewProps) {
  const text = props.compact ? undefined : preview?.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/[#*`>]/g, '').replace(/\s+/g, ' ').trim();
  return <NodeOverviewBody {...props} preview={text} />;
}

export function NodeOverviewBody({ name, source, preview, icon, action, meta, compact = false, variant = 'thought', typeLabel, fileTypes }: OverviewProps) {
  const addsInfo = (value?: string) => !compact && value && value !== name && value !== source && value !== typeLabel;
  const excerpt = addsInfo(preview) ? preview?.slice(0, 240) : undefined;
  const detail = addsInfo(meta) && meta !== excerpt ? meta : undefined;
  return (
    <div className={`node-overview node-overview--${variant}${compact ? ' node-overview--compact' : ''}`} data-node-overview data-type-surface="overview" data-overview-detail={excerpt || detail ? 'preview' : 'name'}>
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
      {excerpt && <p className="node-overview-preview" data-node-preview>{excerpt}</p>}
      {detail && <div className="node-overview-meta">{detail}</div>}
    </div>
  );
}
