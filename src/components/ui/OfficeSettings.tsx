import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ArrowLeft, ChevronDown, ChevronRight, CircleAlert, CircleCheck, FileText, Monitor, RefreshCw, Server } from 'lucide-react';
import { useT } from '../../i18n';
import { useStore } from '../../store';
import { switchProject, useProjects } from '../../store/projects';
import { confirmDialog, useUiStore } from '../../lib/ui-store';
import { officeRuntime, officeDeployment, manageOfficeDeployment, type DeploymentAction, type OfficeDeployment,
  type OfficeMode, type OfficeRuntime } from '../../lib/office-document-client';
import { activeOfficeSessions, canRequestOfficeClose, officeDocumentSnapshot, officeStatusLabel, requestOfficeClose,
  resetOfficeViews, subscribeOfficeDocuments, type OfficeDocumentSession } from '../../lib/office-document-session';
import { documentModeChanged } from '../../lib/document-engine';
import { resolveCard } from '../../lib/side-cards/drafts';
import SettingsHelp from './SettingsHelp';
import './OfficeSettings.css';

function deploymentActions(deployment?: OfficeDeployment): DeploymentAction[] {
  if (!deployment || deployment.engine !== 'ready' || deployment.external) return [];
  if (deployment.state === 'absent') return deployment.offline ? ['offline', 'install'] : ['install'];
  if (deployment.state === 'conflict') return [];
  const actions: DeploymentAction[] = deployment.state === 'running' ? ['stop', 'restart'] : ['start'];
  if (deployment.updateAvailable) actions.push('upgrade');
  return [...actions, 'remove'];
}

function deploymentStatus(deployment?: OfficeDeployment) {
  if (!deployment) return 'deployment.checkHint';
  if (deployment.action) return 'deployment.working';
  if (deployment.state === 'conflict') return 'deployment.conflict';
  if (deployment.engine !== 'ready') return 'deployment.missing';
  if (deployment.state === 'absent') return 'deployment.ready';
  if (deployment.state === 'stopped') return 'deployment.stopped';
  return deployment.healthy ? 'deployment.active' : 'deployment.inactive';
}

function modeDetails(runtime: OfficeRuntime, mode: OfficeMode) {
  const { configured, available } = runtime[mode];
  if (mode === 'local') {
    if (!configured) return 'officeDocument.noLocal';
    return available ? 'officeDocument.onDevice' : 'officeDocument.localOffline';
  }
  if (!configured) return runtime.mode === 'local' && runtime.local.available ? 'officeDocument.optional' : 'officeDocument.missing';
  if (!available) return 'officeDocument.offline';
  return runtime.mode === mode ? 'officeDocument.onService' : 'officeDocument.sendFile';
}

export default function OfficeSettings({ onClose }: { onClose: () => void }) {
  const t = useT();
  const projects = useProjects(state => state.projects);
  const projectId = useProjects(state => state.activeId) ?? 'default';
  const origin = useUiStore(state => state.officeSettingsOrigin);
  const readerMatches = useUiStore(state => !origin?.reader || state.readerNodeId === origin.nodeId
    && (!state.readerAttachmentId || state.readerAttachmentId === origin.attachment.id));
  const source = useStore(state => origin && (state.nodes.find(node => node.id === origin.nodeId)
    ?.data.attachments?.find(file => file.id === origin.attachment.id)
    ?? resolveCard(state.nodes, { projectId: origin.projectId, nodeId: origin.nodeId, id: origin.attachment.id })));
  const canReturn = origin?.host?.isConnected && readerMatches && origin.projectId === projectId && source
    && source.nodeFileRevision === origin.attachment.nodeFileRevision && source.editedDocxRevision === origin.attachment.editedDocxRevision
    && source.content === origin.attachment.content && source.contentVaultId === origin.attachment.contentVaultId
    && source.editedDocxContent === origin.attachment.editedDocxContent;
  const [runtime, setRuntime] = useState<OfficeRuntime>();
  const [deployment, setDeployment] = useState<OfficeDeployment>();
  const [expanded, setExpanded] = useState(false);
  const [instructions, setInstructions] = useState(false);
  const [error, setError] = useState<'officeDocument.switchFailed' | 'officeDocument.refreshFailed'
    | 'officeDocument.visitFailed' | 'deployment.failed'>();
  const [busy, setBusy] = useState(false);
  const mounted = useRef(false);
  useSyncExternalStore(subscribeOfficeDocuments, officeDocumentSnapshot);
  const open = activeOfficeSessions();
  const others = runtime?.editors.filter(item => !open.some(session => (session.remote ?? session.recovery)?.id === item.id)) ?? [];
  const locked = !!(open.length || others.length);
  const setup = runtime && !runtime.server.configured;
  const operations = deploymentActions(deployment);
  const refresh = async () => setRuntime(await officeRuntime());
  const inspect = async () => setDeployment(await officeDeployment());
  const run = async (work: () => Promise<void>, failure: NonNullable<typeof error> = 'officeDocument.refreshFailed') => {
    setBusy(true);
    setError(undefined);
    try { await work(); }
    catch { setError(failure); }
    finally { setBusy(false); }
  };

  useEffect(() => {
    const controller = new AbortController();
    mounted.current = true;
    setBusy(true);
    void officeRuntime(undefined, controller.signal).then(setRuntime).catch(() => {
      if (!controller.signal.aborted) setError('officeDocument.refreshFailed');
    }).finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => { mounted.current = false; controller.abort(); };
  }, []);
  useEffect(() => {
    if (!deployment?.action) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const current = await officeDeployment(controller.signal);
        if (controller.signal.aborted) return;
        setDeployment(current);
        if (!current.action) await refresh();
      } catch { if (!controller.signal.aborted) setError('deployment.failed'); }
    }, 2500);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [deployment]);

  const manage = async (action: DeploymentAction) => {
    const label = t(`deployment.${action}`);
    const message = action === 'remove' ? 'deployment.clear' : action === 'stop' || action === 'restart'
      ? 'deployment.interrupt' : 'deployment.prepare';
    if (action !== 'start' && !await confirmDialog({
      title: label, message: t(message), confirmLabel: label, initialFocus: 'cancel', danger: action === 'remove',
    })) return;
    if (!mounted.current) return;
    await manageOfficeDeployment(action);
    await inspect();
    await refresh();
  };
  const change = async (mode: OfficeMode) => {
    if (activeOfficeSessions().length || locked || busy || deployment?.action) return;
    try { setRuntime(await officeRuntime(mode)); }
    catch (error) { await refresh(); throw error; }
    resetOfficeViews();
    documentModeChanged();
  };
  const visit = async (session: OfficeDocumentSession) => {
    if ((useProjects.getState().activeId ?? 'default') !== session.projectId) await switchProject(session.projectId);
    if (!mounted.current) return;
    const nodes = useStore.getState().nodes;
    const file = session.card ? resolveCard(nodes, session.card)
      : nodes.find(node => node.id === session.nodeId)?.data.attachments?.find(item => item.id === session.attachment.id);
    if ((useProjects.getState().activeId ?? 'default') !== session.projectId || !file || file.documentFrozen
      || !activeOfficeSessions().includes(session)) throw new Error('Document unavailable');
    const ui = useUiStore.getState();
    if (!ui.apiKeyModalOpen || ui.apiKeyModalSection !== 'office') return;
    if (session.card) {
      const { resumeCardEditor } = await import('../side-chat/card-actions');
      if (!mounted.current || !resumeCardEditor(session.card)) throw new Error('Card unavailable');
      ui.setApiKeyModalOpen(false);
      return;
    }
    ui.setApiKeyModalOpen(false);
    ui.setReaderNodeId(session.nodeId, { attachmentId: session.attachment.id, editDocument: session.status !== 'error' && !session.conflict });
  };
  const Chevron = expanded ? ChevronDown : ChevronRight;
  return <section className="settings-page office-settings-page" aria-label={t('settings.office')}>
    <header className="settings-page-heading">
      <h3 className="text-section font-semibold">{t('settings.office')}</h3>
      <button type="button" data-button="quiet" data-office-refresh disabled={busy} onClick={() => void run(refresh)}>
        <RefreshCw size={15} />{t('officeDocument.refresh')}
      </button>
    </header>
    <div className="settings-page-scroll">
      <section className="settings-field-section" data-office-settings>
        <div>
          <h4 className="office-settings-title text-title font-semibold">{t('officeDocument.mode')}
            <SettingsHelp id="office-mode-help" label={t('officeDocument.mode')} hint={t('officeDocument.formats')} />
          </h4>
          <p className="settings-field-hint">{t('officeDocument.scope')}</p>
        </div>
        {!runtime && busy && <p className="settings-field-hint" role="status">{t('officeDocument.checking')}</p>}
        {runtime && <div className="office-modes">
          {(['local', 'server'] as const).map(mode => {
            const current = runtime.mode === mode;
            const { configured, available } = runtime[mode];
            const local = mode === 'local';
            const Icon = local ? Monitor : Server;
            return <div key={mode} className="office-settings-row" data-selected={current || undefined}>
              <Icon size={20} strokeWidth={1.7} aria-hidden />
              <div>
                <span className="settings-field-title">{t(local ? 'officeDocument.local' : 'officeDocument.server')}</span>
                <span className="settings-field-hint">{t(modeDetails(runtime, mode))}</span>
              </div>
              <div data-action-group="tool">
                {current && <span className="office-current text-control" data-office-current={mode} data-available={available}>
                  {available ? <CircleCheck size={16} /> : <CircleAlert size={16} />}
                  {t(available ? 'officeDocument.current' : 'officeDocument.selected')}
                </span>}
                {!local && setup ? <button type="button" data-button="secondary" data-office-manage aria-expanded={expanded}
                  aria-controls="office-management" onClick={() => setExpanded(!expanded)}>
                  {t('officeDocument.setup')}<Chevron size={15} />
                </button> : !current && configured && <button type="button" data-button="secondary" data-office-mode={mode}
                  disabled={busy || locked || !!deployment?.action || !available}
                  onClick={() => void run(() => change(mode), 'officeDocument.switchFailed')}>
                  {t(local ? 'officeDocument.useLocal' : 'officeDocument.useService')}
                </button>}
              </div>
            </div>;
          })}
        </div>}
        {error && error !== 'deployment.failed' && <p className="text-control text-warning" role="alert">{t(error)}</p>}
      </section>
      {locked && <section className="settings-field-section" data-office-files>
        <div>
          <h4 className="office-settings-title text-title font-semibold">{t('officeDocument.openFiles')}
            <SettingsHelp above id="office-files-help" label={t('officeDocument.openFiles')} hint={t('officeDocument.keepDraft')} />
          </h4>
          <p className="settings-field-hint">{t('officeDocument.finishFirst')}</p>
        </div>
        {open.map(session => {
          const name = projects.find(item => item.id === session.projectId)?.name;
          const failed = session.status === 'error';
          const warning = failed || session.dirty || session.conflict || session.saveFailed || !!session.ackRevision;
          return <div key={session.key} className="office-settings-row" data-office-file={session.attachment.id}>
            <FileText size={20} strokeWidth={1.7} aria-hidden />
            <div>
              <div className="office-file-details">
                <span className="settings-field-title">{session.attachment.name}</span>
                <span className="text-control" data-warning={warning || undefined}>{t(officeStatusLabel(session))}</span>
              </div>
              {name && <span className="settings-field-hint">{name}</span>}
            </div>
            <div data-action-group="tool">
              {!(failed && origin?.attachment.id === session.attachment.id && origin.projectId === session.projectId && canReturn) &&
                <button type="button" data-button="secondary" data-office-visit disabled={busy || session.closing || session.saving}
                  onClick={() => void run(() => visit(session), 'officeDocument.visitFailed')}>
                  {t(failed || session.conflict ? 'officeDocument.viewFile' : 'document.continueEditing')}
                </button>}
              <button type="button" data-button="quiet" data-office-close-file disabled={busy || !canRequestOfficeClose(session)}
                onClick={() => void run(async () => { if (await requestOfficeClose(session)) await refresh(); })}>
                {t('officeDocument.close')}
              </button>
            </div>
          </div>;
        })}
        {others.map(item => <p className="settings-field-hint" key={item.id}>
          {item.name} · {item.hasDraft && t('officeDocument.draft') + ' · '}{t('officeDocument.otherWindow')}
        </p>)}
      </section>}
      {runtime && (!setup || expanded) && <section className="settings-field-section" data-office-deployment>
        {!setup && <h4><button type="button" className="office-disclosure text-title font-semibold" data-office-manage
          aria-expanded={expanded} aria-controls="office-management" onClick={() => setExpanded(!expanded)}>
          {t('deployment.title')}<Chevron size={16} />
        </button></h4>}
        {expanded && <div id="office-management" className="settings-field-section">
          <div className="office-settings-row">
            <div>
              <h5 className="settings-field-title">{t('deployment.existing')}</h5>
              {deployment?.external && <p className="settings-field-hint">{t('deployment.external')}</p>}
            </div>
            <button type="button" data-button="quiet" data-office-instructions aria-expanded={instructions}
              aria-controls="office-instructions" onClick={() => setInstructions(!instructions)}>
              {t(instructions ? 'deployment.hide' : 'deployment.guideConnection')}
            </button>
          </div>
          {instructions && <div className="office-instructions text-control" id="office-instructions">
            <p>{t('deployment.desktop')}</p><p>{t('deployment.backend')}</p>
          </div>}
          {!deployment?.external && <div>
            <div className="office-settings-row">
              <div>
                <h5 className="office-settings-title text-control font-medium">{t('deployment.local')}
                  <SettingsHelp above id="office-deploy-help" label={t('deployment.local')} hint={t('deployment.engine')} />
                </h5>
                <p className="settings-field-hint" role="status">
                  {t(deploymentStatus(deployment))}
                  {deployment?.engine === 'ready' && deployment.state !== 'conflict' && deployment.version && <span> · {deployment.version}</span>}
                </p>
              </div>
              <button type="button" data-button="secondary" data-office-inspect disabled={busy} onClick={() => void run(inspect, 'deployment.failed')}>
                {t('deployment.check')}
              </button>
            </div>
            {deployment && deployment.engine !== 'ready' && deployment.state !== 'conflict' &&
              <a className="inline-flex min-h-control-size items-center text-control text-accent hover:underline"
                href="https://docs.docker.com/desktop/setup/install/" target="_blank" rel="noreferrer">
                {t('deployment.guide')}
              </a>}
          </div>}
          {(error === 'deployment.failed' || deployment?.error && deployment.engine === 'ready') &&
            <p role="alert" className="text-control text-warning">{t('deployment.failed')}</p>}
          {runtime.mode === 'server' && operations.some(op => op !== 'start') && <p className="settings-field-hint">{t('deployment.useLocal')}</p>}
          {operations.length > 0 && <div data-action-group="tool">
            {operations.map(op => <button type="button" key={op} data-button="secondary" data-office-deploy={op}
              disabled={busy || !!deployment?.action || (runtime.mode === 'server' && op !== 'start')}
              onClick={() => void run(() => manage(op), 'deployment.failed')}>{t(`deployment.${op}`)}</button>)}
          </div>}
        </div>}
      </section>}
    </div>
    {origin && <footer className="settings-page-footer office-settings-row border-t">
      <FileText size={18} aria-hidden />
      <span className="settings-field-title">{canReturn ? source.name : t('officeDocument.sourceChanged')}</span>
      <button type="button" data-button="primary" data-office-return onClick={onClose}>
        <ArrowLeft size={15} />{t(canReturn ? 'officeDocument.return' : 'common.close')}
      </button>
    </footer>}
  </section>;
}
