import { useEffect, useState, useSyncExternalStore } from 'react';
import { useT } from '../../i18n';
import { switchProject, useProjects } from '../../store/projects';
import { confirmDialog, useUiStore } from '../../lib/ui-store';
import { officeRuntime, officeDeployment, manageOfficeDeployment, type DeploymentAction, type OfficeDeployment,
  type OfficeMode, type OfficeRuntime } from '../../lib/office-document-client';
import { activeOfficeSessions, officeDocumentSnapshot, requestOfficeClose, resetOfficeViews, subscribeOfficeDocuments,
  type OfficeDocumentSession } from '../../lib/office-document-session';
import { documentModeChanged } from '../../lib/document-engine';

const action = 'min-h-control-size rounded-control border border-line px-3 text-control hover:bg-wash disabled:opacity-50';

export default function OfficeSettings() {
  const t = useT();
  const projects = useProjects(state => state.projects);
  const [runtime, setRuntime] = useState<OfficeRuntime>();
  const [deployment, setDeployment] = useState<OfficeDeployment>();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  useSyncExternalStore(subscribeOfficeDocuments, officeDocumentSnapshot);
  const open = activeOfficeSessions();
  const others = runtime?.editors.filter(item => !open.some(session => (session.remote ?? session.recovery)?.id === item.id)) ?? [];
  const locked = !!(open.length || others.length);
  useEffect(() => {
    const controller = new AbortController();
    void officeRuntime(undefined, controller.signal).then(setRuntime).catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    });
    return () => controller.abort();
  }, []);
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setFailed(false);
    try { await work(); }
    catch { setFailed(true); }
    finally { setBusy(false); }
  };
  const refresh = async () => setRuntime(await officeRuntime());
  const inspect = async () => { setDeployment(await officeDeployment()); };
  useEffect(() => {
    if (!deployment?.action) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const current = await officeDeployment(controller.signal);
        setDeployment(current);
        if (!current.action) await refresh();
      } catch { if (!controller.signal.aborted) setFailed(true); }
    }, 2500);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [deployment]);
  const operations: DeploymentAction[] = [];
  if (deployment?.engine === 'ready' && !deployment.external) {
    if (deployment.state === 'absent') {
      if (deployment.offline) operations.push('offline');
      operations.push('install');
    } else if (deployment.state === 'running' || deployment.state === 'stopped') {
      if (deployment.state === 'running') operations.push('stop', 'restart');
      else operations.push('start');
      if (deployment.updateAvailable) operations.push('upgrade');
      operations.push('remove');
    }
  }
  const manage = async (action: DeploymentAction) => {
    const label = t(`deployment.${action}`);
    if (['install', 'offline', 'upgrade', 'remove'].includes(action) && !await confirmDialog({
      title: label, message: t(action === 'remove' ? 'deployment.clear' : 'deployment.prepare'),
      confirmLabel: label, initialFocus: 'cancel', danger: action === 'remove',
    })) return;
    await manageOfficeDeployment(action);
    await inspect();
    await refresh();
  };
  const change = async (mode: OfficeMode) => {
    if (activeOfficeSessions().length || locked || busy) return;
    try { setRuntime(await officeRuntime(mode)); }
    catch (error) {
      await refresh();
      throw error;
    }
    resetOfficeViews();
    documentModeChanged();
  };
  const visit = async (session: OfficeDocumentSession) => {
    if ((useProjects.getState().activeId ?? 'default') !== session.projectId) await switchProject(session.projectId);
    if ((useProjects.getState().activeId ?? 'default') !== session.projectId) throw new Error('Project unavailable');
    const ui = useUiStore.getState();
    ui.setApiKeyModalOpen(false);
    ui.setReaderNodeId(session.nodeId, { attachmentId: session.attachment.id, editDocument: true });
  };
  return <>
    <section className="settings-field-section" data-office-settings>
      <h4 className="text-title font-semibold">{t('officeDocument.mode')}</h4>
      <p className="settings-field-hint">{t('officeDocument.scope')}</p>
      {runtime && (['local', 'server'] as const).map(mode =>
        <div className="settings-field-row" key={mode}>
          <div>
            <span className="settings-field-title">{t(mode === 'local' ? 'officeDocument.local' : 'officeDocument.server')}</span>
            <span className="settings-field-hint">{t(runtime[mode].available ? 'officeDocument.available'
              : !runtime[mode].configured ? 'officeDocument.missing' : 'officeDocument.offline')}</span>
          </div>
          <div className="justify-self-end">
            {runtime.mode === mode ? <span className="settings-field-status" data-office-current={mode}>{t('officeDocument.current')}</span>
              : <button type="button" className={action} data-office-mode={mode} disabled={busy || locked || !!deployment?.action || !runtime[mode].available}
                onClick={() => void run(() => change(mode))}>{t('officeDocument.switch')}</button>}
          </div>
        </div>)}
      {failed && <p className="text-control text-ink-muted" role="alert">{t('officeDocument.switchFailed')}</p>}
      <div><button type="button" className={action} disabled={busy} onClick={() => void run(refresh)}>{t('officeDocument.refresh')}</button></div>
    </section>
    {locked && <section className="settings-field-section">
      <h4 className="text-title font-semibold">{t('officeDocument.openFiles')}</h4>
      <p className="settings-field-hint">{t('officeDocument.finishFirst')}</p>
      {open.map(session => <div key={session.key} className="settings-field-row">
        <div>
          <span className="settings-field-title">{session.attachment.name}</span>
          <span className="settings-field-hint">{[projects.find(item => item.id === session.projectId)?.name,
            t(session.saving ? 'officeDocument.saving' : session.dirty ? 'officeDocument.draft' : 'officeDocument.saved')].filter(Boolean).join(' · ')}</span>
        </div>
        <div className="flex flex-wrap justify-end gap-related">
          <button type="button" className={action} disabled={busy} onClick={() => void run(() => visit(session))}>{t('exit.review')}</button>
          <button type="button" className={action} disabled={busy || session.saving || session.status === 'loading'}
            onClick={() => void run(async () => { await requestOfficeClose(session); await refresh(); })}>{t('officeDocument.close')}</button>
        </div>
      </div>)}
      {others.map(item => <p className="settings-field-hint" key={item.id}>{item.name} · {t('officeDocument.otherWindow')}</p>)}
    </section>}
    {runtime && <section className="settings-field-section" data-office-deployment>
      <h4 className="text-title font-semibold">{t('deployment.title')}</h4>
      <p className="settings-field-hint" role="status">
        {t(!deployment ? 'deployment.engine' : deployment.external ? 'deployment.external' : deployment.action ? 'deployment.working'
          : deployment.engine !== 'ready' ? 'deployment.missing' : deployment.state === 'absent' ? 'deployment.ready'
            : deployment.state === 'stopped' ? 'deployment.stopped' : deployment.healthy ? 'deployment.active' : 'deployment.inactive')}
        {deployment?.engine === 'ready' && <span className="font-mono"> · {deployment.version}</span>}
      </p>
      {deployment?.error && deployment.engine === 'ready' && <p role="alert" className="settings-field-hint">
        {t('deployment.failed')} <span className="font-mono">{deployment.error}</span>
      </p>}
      {runtime.mode === 'server' && operations.length > 0 && <p className="settings-field-hint">{t('deployment.useLocal')}</p>}
      <div className="flex flex-wrap gap-related">
        <button type="button" className={action} disabled={busy} onClick={() => void run(inspect)}>{t('deployment.check')}</button>
        {deployment && !deployment.external && deployment.engine !== 'ready' &&
          <a className="inline-flex min-h-control-size items-center text-control text-accent hover:underline"
            href="https://docs.docker.com/desktop/setup/install/" target="_blank" rel="noreferrer">
            {t('deployment.guide')}
          </a>}
        {operations.map(op => <button type="button" key={op} className={action} data-office-deploy={op}
          disabled={busy || !!deployment?.action || (runtime.mode === 'server' && op !== 'start')}
          onClick={() => void run(() => manage(op))}>{t(`deployment.${op}`)}</button>)}
      </div>
    </section>}
  </>;
}
