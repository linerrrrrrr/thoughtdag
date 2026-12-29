import { Check } from 'lucide-react';
import { AgentSourceIcon, ApiSourceIcon, SettingsIcon } from '../../lib/ui-icons';
import { fmt, useT } from '../../i18n';
import { useUiStore, type AnswerLane } from '../../lib/ui-store';
import { draftExecutionModels, useModels } from '../../lib/use-models';
import { runtimeOf } from '../../lib/agents/agent-runtime';
import { compactModel, connectionFor, connectionLabel, joinParts, laneLabel, modelConnections, resolvedDefaults } from '../../lib/model-connections';
import './CanvasModelMenu.css';

export default function CanvasModelMenu({ onPick, onSettings }: {
  onPick: (id: string) => void;
  onSettings?: (lane: AnswerLane) => void;
}) {
  const t = useT();
  const data = useModels();
  const saved = useUiStore(s => s.answerDefaults);
  const choices = draftExecutionModels(data);
  const defaults = resolvedDefaults(data, saved, choices);
  const sources = modelConnections(data, choices);
  return <>
    <h2 className="canvas-model-menu-header text-control font-semibold">{t('connections.start')}</h2>
    <div className="canvas-model-menu-body canvas-model-modes">
      {(['chat', 'agent'] as const).map(lane => {
        const label = laneLabel(lane);
        const id = defaults[lane];
        const active = choices.find(m => m.id === id);
        const source = connectionFor(sources, id);
        const details = source && connectionLabel(source, runtimeOf(id));
        const selected = lane === saved.mode;
        const Icon = lane === 'agent' ? AgentSourceIcon : ApiSourceIcon;
        const edit = fmt(t('connections.editDefault'), { lane: label });
        return <div key={lane} className="canvas-model-mode">
          <button type="button" className="agent-options-model draft-source-option text-control" data-default-mode={label}
            aria-pressed={selected} disabled={!active && !onSettings}
            onClick={() => active ? onPick(active.id) : onSettings?.(lane)}>
            <span className="draft-source-icon"><Icon size={16} strokeWidth={1.75} aria-hidden /></span>
            <span className="draft-source-option-name">
              <span className="font-medium">{joinParts(label, active && compactModel(active.id))}</span>
              <span className="text-meta text-ink-muted">{active && details ? joinParts(details.title, details.detail)
                : data?.agentsPending && lane === 'agent' ? t('connection.checking')
                : id ? t('connections.missing') : t('connections.chooseSource')}</span>
            </span>
            {selected && <Check size={14} aria-hidden />}
          </button>
          {onSettings && <button type="button" className="canvas-model-refresh" data-mode-edit={label} data-model-settings-entry
            aria-label={edit} data-tooltip={edit} onClick={() => onSettings(lane)}>
            <SettingsIcon size={15} strokeWidth={1.75} aria-hidden />
          </button>}
        </div>;
      })}
    </div>
  </>;
}
