import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft } from 'lucide-react';
import { fmt, useT } from '../../i18n';
import { apiPreset, type ApiDrafts } from '../../lib/api-editor';
import { apiExecutor } from '../../lib/agents/api-connection';
import { connectionFor, modelConnections, toolName, type ModelConnection } from '../../lib/model-connections';
import { storedProviders, type ProviderPreset, type RuntimeProvider } from '../../lib/runtime-providers';
import { toast, useUiStore, type AnswerLane } from '../../lib/ui-store';
import { useDismissableLayer } from '../../lib/use-dismissable-layer';
import { getCachedModels, draftExecutionModels } from '../../lib/use-models';
import type { ConnectionSettingsState } from '../../lib/use-connection-settings';
import type { AgentRuntime } from '../../types';
import AgentConnectionSection from './AgentConnectionSection';
import AgentVerification from './AgentVerification';
import AnswerModelSettings, { type OpenSource } from './AnswerModelSettings';
import ApiCatalog from './ApiCatalog';
import ApiConnectionEditor from './ApiConnectionEditor';
import ConnectionSources, { ConnectionDetails } from './ConnectionSources';
import type { PlanActions } from './PlanChatSettings';
import './ConnectionSettings.css';

type Page = 'providers' | 'agents' | 'accounts' | 'apis';
type AddTarget = { page: 'apis' | 'accounts'; lane: AnswerLane; runtime?: AgentRuntime };

type Props = {
  section: Page; state: ConnectionSettingsState; actions: PlanActions; drafts: ApiDrafts;
  close: () => void; children?: ReactNode;
};

export default function ConnectionSettings({ section, state, actions, drafts, close, children }: Props) {
  const t = useT();
  const entry = useUiStore(s => s.connectionEntry);
  const hint = useUiStore(s => s.apiKeyPresetHint);
  const minted = useUiStore(s => s.oauthMintedKey);
  const [target, setTarget] = useState<AddTarget>();
  const [editor, setEditor] = useState<string>();
  const [detailId, setDetailId] = useState<string | undefined>(() => entry?.detail ? connectionFor(state.sources, entry.model)?.id : undefined);
  const [tool, setTool] = useState<AgentRuntime>();
  const panel = useRef<HTMLElement>(null);
  const focus = useRef<HTMLElement | null>(null);
  const page = target?.page ?? section;
  const form = editor ? drafts.drafts[editor] : undefined;
  const detail = detailId ? state.sources.find(s => s.id === detailId) : undefined;
  const add: OpenSource = (page, lane, runtime) => {
    focus.current = document.activeElement as HTMLElement;
    setTarget({ page, lane, runtime });
    if (section === 'agents') setTool(runtime);
  };
  function openForm(preset: ProviderPreset, provider?: RuntimeProvider) {
    focus.current = document.activeElement as HTMLElement;
    setEditor(drafts.open(preset, state.providers, provider, target?.runtime));
  }
  const back = () => {
    if (editor) setEditor(undefined);
    else if (detailId) setDetailId(undefined);
    else if (target) setTarget(undefined);
    else return close();
    requestAnimationFrame(() => {
      const root = panel.current;
      if (!root) return;
      const selector = form ? (form.original ? '[data-provider-edit]' : '[data-api-preset="' + form.preset.id + '"]')
        : detailId ? '[data-connection-id="' + CSS.escape(detailId) + '"] .connection-record-open'
        : section === 'providers' ? '[data-field="' + target?.lane + '-source"]' : '[data-runtime="' + tool + '"] button';
      const opener = focus.current?.isConnected ? focus.current : root.querySelector<HTMLElement>(selector);
      (opener ?? root.querySelector<HTMLElement>('button:enabled'))?.focus({ preventScroll: false });
    });
  };
  const nested = !!(editor || detailId || target);
  useDismissableLayer({ open: nested, refs: [panel], dismissOnOutside: false, restoreFocus: false, onDismiss: back });
  useEffect(() => {
    if (section !== 'apis' || (!hint && !minted)) return;
    // The OAuth callback can arrive from another window while this page is already mounted.
    const frame = requestAnimationFrame(() => {
      const store = useUiStore.getState();
      const preset = apiPreset(minted ? 'openrouter' : hint!);
      const prior = minted && form?.preset.id === 'openrouter' ? form.original : undefined;
      setEditor(drafts.open(preset, storedProviders(), prior, undefined, minted || undefined));
      if (minted) store.setOauthMintedKey(null);
      if (hint) store.setApiKeyPresetHint(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [hint, minted, section, drafts, form]);
  useLayoutEffect(() => {
    if (!nested) return;
    const root = panel.current;
    root?.querySelector<HTMLElement>('.settings-page-scroll')?.scrollTo(0, 0);
    root?.querySelector<HTMLElement>('[data-api-editor] input[name="connectionName"], .connection-search input, [data-back]')?.focus({ preventScroll: true });
  }, [nested, editor, detailId, target]);

  function afterAdd(source?: ModelConnection) {
    setEditor(undefined);
    if (!target || !source) return;
    setTarget(undefined);
    const select = section === 'providers';
    if (target.runtime && source.kind === 'api') {
      const provider = storedProviders().find(p => p.id === source.id);
      if (provider && apiExecutor(target.runtime, provider)) {
        state.setChecking({ provider, runtime: target.runtime, source, select });
      }
    } else if (select) state.selectAdded(source, target.lane, target.runtime);
  }
  function loginComplete(id: string) {
    const catalog = getCachedModels();
    const source = modelConnections(catalog, draftExecutionModels(catalog)).find(s => s.id === id);
    afterAdd(source);
  }
  const title = form?.original ? t('connections.editApi') : form || target?.page === 'apis'
    ? target?.runtime ? fmt(t('connections.apiFor'), { name: toolName(target.runtime) }) : t('connections.apiAdd')
    : detailId ? t(page === 'accounts' ? 'connections.accountDetails' : 'connections.details') : t(`settings.${page}`);
  const toCaller = entry && entry.from !== 'toolbar' ? t(entry.from === 'landing' ? 'connections.returnHome' : 'connections.returnNode') : null;
  return <>
    <section className="settings-page" aria-label={title} ref={panel} data-nested={nested || !!toCaller || undefined}>
      <header className="settings-page-heading">
        {nested && <button type="button" className="connection-icon" data-back onClick={back}
          aria-label={t('connections.back')}><ArrowLeft size={18} aria-hidden /></button>}
        <h3 className="text-section font-semibold">{title}</h3>
        {toCaller && <button type="button" className="connection-link ms-auto text-control" onClick={close}>{toCaller}</button>}
      </header>
      {form ? <ApiConnectionEditor key={editor} form={form} drafts={drafts} runtime={target?.runtime}
        onCancel={back} onSave={item => { afterAdd(item); toast('success', t('connections.apiUpdated')); }} />
        : page === 'providers' ? <AnswerModelSettings state={state} add={add} />
        : <div key={detailId ?? page} className="settings-page-scroll">
          {page === 'agents' ? <AgentConnectionSection state={state} add={add} initialTool={tool}>{children}</AgentConnectionSection>
            : detailId ? detail ? <ConnectionDetails state={state} actions={actions} source={detail}
              edit={provider => openForm(apiPreset(provider.preset), provider)}
              onRemove={() => { drafts.clear(detailId); setDetailId(undefined); }} />
              : <p className="connection-empty text-control">{t('connections.unavailable')}</p>
            : target?.page === 'apis' ? <div className="connection-stack text-control">
              <ApiCatalog providers={state.providers} select={openForm} runtime={target.runtime} standalone />
            </div>
            : <ConnectionSources runtime={target?.runtime} state={state} actions={actions} kind={page === 'accounts' ? 'account' : 'api'}
                details={item => { focus.current = document.activeElement as HTMLElement; setDetailId(item.id); }}
                onConnected={target ? loginComplete : undefined}>
                {page === 'apis' && <ApiCatalog providers={state.providers} select={openForm} />}
              </ConnectionSources>}
        </div>}
    </section>
    {state.checking && <AgentVerification state={state} request={state.checking} />}
  </>;
}
