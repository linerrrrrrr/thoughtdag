import { useDismissableLayer } from '../../lib/use-dismissable-layer';
import { useCanvasToolCard } from '../../lib/use-canvas-tool-card';
import { useRef, useEffect, useId, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { SettingsIcon } from '../../lib/ui-icons';
import { useUiStore, toast } from '../../lib/ui-store';
import { useT } from '../../i18n';
import JudgeSettings from './JudgeSettings';
import ConnectionSettings from './ConnectionSettings';
import { useConnectionSettings } from '../../lib/use-connection-settings';
import { useApiDrafts } from '../../lib/api-editor';
import { usePlanActions } from '../../lib/use-plan-actions';
import { restoreCanvasToolbarFocus } from '../../lib/use-responsive-canvas-header';

import { NodePreferences, InterfacePreferences } from '../CanvasPreferences';
import EdgeRoutingControls from '../EdgeRoutingControls';
import { JudgeToggle, ToolsSettings } from './CanvasModelSettings';
import OfficeSettings from './OfficeSettings';
import CodeSettings from './CodeSettings';
import VisualPreferences from './VisualPreferences';
import OverviewCanvasSettings from './OverviewCanvasSettings';
import HighlightPromptSettings from './HighlightPromptSettings';
import SettingsNavigation from './SettingsNavigation';
import '../../design-system/settings-spacing.css';
import './WorkspaceSettings.css';

function BrowserNotificationSettings() {
  const t = useT();
  const hintId = useId();
  const [permission, setPermission] = useState(() => Notification.permission);
  const [pending, setPending] = useState(false);
  useEffect(() => {
    // Site permissions can change while Settings stays open.
    const refresh = () => setPermission(Notification.permission);
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, []);
  const request = async () => {
    setPending(true);
    try {
      setPermission(await Notification.requestPermission());
    } catch {
      toast('error', t('settings.notificationsError'));
    } finally {
      setPending(false);
    }
  };
  return <div data-agent-notifications={permission}>
    <div className="settings-field-row">
      <span className="settings-field-title">{t('settings.notifications')}</span>
      <div className="settings-field-status">
        {permission === 'default'
          ? <button type="button" className="settings-add-button text-control disabled:opacity-50"
              aria-describedby={hintId} disabled={pending} onClick={request}>{t('settings.notificationsEnable')}</button>
          : <span role="status">{t(permission === 'granted' ? 'settings.notificationsAllowed' : 'settings.notificationsBlocked')}</span>}
      </div>
    </div>
    <p id={hintId} className="settings-field-hint">{t(permission === 'denied' ? 'settings.notificationsDeniedHint' : 'settings.notificationsHint')}</p>
  </div>;
}

export default function WorkspaceSettings() {
  const t = useT();
  const requestedOpen = useUiStore((s) => s.apiKeyModalOpen);
  const setOpen = useUiStore((s) => s.setApiKeyModalOpen);
  const open = useCanvasToolCard('settings', requestedOpen, () => setOpen(false), { placement: 'modal' });
  const section = useUiStore(s => s.apiKeyModalSection);
  const connectionPage = section === 'agents' || section === 'providers' || section === 'apis' || section === 'accounts';
  const connections = useConnectionSettings(open && connectionPage);
  const planActions = usePlanActions();
  const drafts = useApiDrafts();
  const [anysearchDraft, setAnysearchDraft] = useState(() => useUiStore.getState().anysearchKey);
  const layerRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const backdropPress = useRef(false);
  useLayoutEffect(() => {
    if (!requestedOpen) return;
    const focused = document.activeElement;
    openerRef.current = focused instanceof HTMLElement && focused !== document.body ? focused : null;
  }, [requestedOpen]);
  const closeSettings = () => {
    const documentHost = useUiStore.getState().officeSettingsOrigin?.host;
    setOpen(false);
    const opener = openerRef.current?.isConnected ? openerRef.current : documentHost;
    restoreCanvasToolbarFocus(opener?.isConnected && opener.getClientRects().length
      ? opener : document.querySelector('[data-settings-entry]'));
  };
  useDismissableLayer({
    open, refs: [layerRef], modal: true, restoreFocus: false, dismissOnOutside: false,
    onDismiss: () => {
      if (section === 'tools') setAnysearchDraft(useUiStore.getState().anysearchKey);
      closeSettings();
    },
  });

  if (!open) return null;

  return createPortal((
    <div data-scrim="viewport" data-scrim-light="strong" className="workspace-settings-backdrop" data-type-surface="portal" data-cursor="native" data-settings-backdrop
      onPointerDownCapture={event => { backdropPress.current = event.button === 0 && event.target === event.currentTarget; }}
      onPointerCancel={() => { backdropPress.current = false; }}
      onClick={event => {
        if (backdropPress.current && event.target === event.currentTarget) closeSettings();
        backdropPress.current = false;
      }}>
      <div ref={layerRef} id="workspace-settings" role="dialog" aria-modal="true" aria-labelledby="workspace-settings-title"
        tabIndex={-1} className="workspace-settings" data-settings-panel
        data-model-connection-panel={connectionPage ? '' : undefined}
        data-connection-page={connectionPage ? section : undefined}>
        <div className="workspace-settings-layout">
          <h2 id="workspace-settings-title" className="settings-identity text-heading font-semibold">
            <SettingsIcon size={20} strokeWidth={1.75} aria-hidden="true" />
            {t('settings.title')}
          </h2>
          <button type="button" onClick={closeSettings} aria-label={t('common.close')}
            className="settings-close flex h-8 w-8 items-center justify-center rounded-control text-ink-muted hover:bg-wash focus-visible:outline-accent">
            <X size={18} strokeWidth={1.75} aria-hidden="true" />
          </button>
          <SettingsNavigation section={section} onChange={next => setOpen(true, next)} />
          {connectionPage ? <ConnectionSettings key={section} section={section} state={connections}
            actions={planActions} drafts={drafts} close={closeSettings}>
            {!window.desktop && window.isSecureContext && (window.top === window || window.frameElement)
              && typeof window.Notification?.requestPermission === 'function' &&
              <div className="settings-section-divider"><BrowserNotificationSettings /></div>}
          </ConnectionSettings> : section === 'office' ? <OfficeSettings onClose={closeSettings} />
            : section === 'demoCanvas' ? <OverviewCanvasSettings /> : <section className="settings-page" aria-label={t(`settings.${section}`)}>
            <header className="settings-page-heading">
              <h3 className="text-section font-semibold">{t(`settings.${section}`)}</h3>
            </header>
            <div key={section} className="settings-page-scroll">
              {section === 'judge' &&
                <p className="settings-page-intro text-control text-ink-muted">
                  {t('judge.oneLine')}
                </p>}
              {section === 'general' && <InterfacePreferences />}
              {section === 'visual' && <VisualPreferences />}
              {section === 'code' && <CodeSettings />}
              {section === 'nodes' && <NodePreferences />}
              {section === 'edges' && <EdgeRoutingControls />}
              {section === 'highlights' && <HighlightPromptSettings />}
              {section === 'tools' && <ToolsSettings anysearchDraft={anysearchDraft} setAnysearchDraft={setAnysearchDraft} />}
              {section === 'judge' && <><JudgeToggle /><JudgeSettings /></>}
            </div>
            {(section === 'nodes' || section === 'edges') &&
              <footer className="settings-page-footer flex justify-end border-t">
                <button type="button" data-button="secondary" data-preview-settings={section}
                  onClick={() => useUiStore.getState().setVisualPreview({ section })}>
                  {t('visualSettings.preview')}
                </button>
              </footer>}
          </section>}
        </div>
      </div>
    </div>
  ), document.body);
}
