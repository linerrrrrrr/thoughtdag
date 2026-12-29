import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { fmt, useT } from '../../i18n';
import { checkAgentModel } from '../../lib/agents/api-connection';
import { toolName } from '../../lib/model-connections';
import { sameEndpoint, saveProviders, storedProviders } from '../../lib/runtime-providers';
import { toast } from '../../lib/ui-store';
import type { CheckRequest, ConnectionSettingsState } from '../../lib/use-connection-settings';
import { useDismissableLayer } from '../../lib/use-dismissable-layer';
import { getCachedModels, setModelsCache } from '../../lib/use-models';
import ConnectionLogo from './ConnectionLogo';

export default function AgentVerification({ request, state }: {
  request: CheckRequest; state: ConnectionSettingsState;
}) {
  const t = useT();
  const id = useId();
  const { runtime, source, provider } = request;
  const dialog = useRef<HTMLDivElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const controller = useRef<AbortController>(undefined);
  const available = provider.models.filter(m => !provider.verifiedModels?.[runtime]?.includes(m.id));
  const [selected, select] = useState(() => new Set(available.slice(0, 1).map(m => m.id)));
  const [index, setIndex] = useState(0);
  const [error, setError] = useState('');
  const close = () => { controller.current?.abort(); state.setChecking(undefined); };
  useDismissableLayer({ open: true, modal: true, refs: [dialog], onDismiss: close, dismissOnOutside: false });
  useLayoutEffect(() => { cancel.current?.focus(); }, []);
  useEffect(() => () => controller.current?.abort(), []);

  const verify = async () => {
    if (controller.current || !selected.size) return;
    const models = available.filter(m => selected.has(m.id));
    const abort = new AbortController();
    controller.current = abort;
    setError('');
    const ok: string[] = [];
    try {
      for (const [i, model] of models.entries()) {
        if (abort.signal.aborted) return;
        setIndex(i + 1);
        if (await checkAgentModel(provider, runtime, model, abort.signal).catch(() => false)) ok.push(model.id);
      }
      if (abort.signal.aborted) return;
      if (!ok.length) return setError(t('connections.checkFailed'));
      const current = storedProviders();
      const item = current.find(p => p.id === provider.id);
      const data = getCachedModels();
      if (!data || !item || !sameEndpoint(item, provider) || ok.some(id => !item.models.some(m => m.id === id))) {
        return setError(t('connections.stale'));
      }
      item.verifiedModels = { ...item.verifiedModels, [runtime]: [...new Set([...(item.verifiedModels?.[runtime] ?? []), ...ok])] };
      saveProviders(current);
      setModelsCache(data);
      state.didVerify(request, ok);
      const failed = models.length - ok.length;
      toast(failed ? 'info' : 'success', fmt(t(failed ? 'connections.checkPartial' : 'connections.checkOk'), { n: ok.length, failed }));
    } catch { setError(t('storage.writeFailed')); }
    finally { controller.current = undefined; setIndex(0); }
  };

  return <div data-scrim="surface" data-scrim-light="dim" className="connection-overlay" data-cursor="native" onClick={e => { if (e.target === e.currentTarget) close(); }}>
    <div ref={dialog} role="dialog" tabIndex={-1} aria-modal="true" aria-labelledby={id} data-dialog-layout="flow" className="connection-check text-control">
      <h4 id={id} className="connection-heading text-title font-semibold">
        <ConnectionLogo source={runtime} />{fmt(t('connections.checkTitle'), { name: toolName(runtime) })}
      </h4>
      <div className="connection-sheet">
        <div className="connection-name">
          <span className="font-medium">{source.name}</span>
          <span className="connection-badge text-meta">{provider.protocol === 'responses' ? 'Responses' : 'Chat Completions'}</span>
        </div>
        <div className="connection-test-models">
          {available.map(model => <label key={model.id}>
            <input type="checkbox" disabled={!!index} checked={selected.has(model.id)} onChange={event => {
              const values = new Set(selected);
              if (event.target.checked) values.add(model.id); else values.delete(model.id);
              setError(''); select(values);
            }} />
            <code>{model.id}</code>
          </label>)}
        </div>
      </div>
      <p role="status" className={error ? 'text-danger' : 'text-ink-muted'}>
        {error || (index ? fmt(t('connections.checking'), { n: index, total: selected.size }) : t('connections.checkHint'))}
      </p>
      <div data-action-group="form">
        <button type="button" ref={cancel} data-button="quiet" onClick={close}>{t('common.cancel')}</button>
        <button type="button" data-button="primary" data-confirm-check disabled={!selected.size || !!index}
          onClick={() => void verify()}>{t(request.select ? 'connections.checkAndUse' : 'connections.checkAction')}</button>
      </div>
    </div>
  </div>;
}
