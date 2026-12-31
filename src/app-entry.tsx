import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { bootProjects } from './store/projects'
import { isViewerMode, bootViewer } from './lib/viewer'
import { initAppearance } from './lib/appearance'
import { initAppZoom } from './lib/app-zoom'
import { installDshSessionsBridge } from './lib/agents/harness-bridge'
import { ensureAgentHost } from './lib/agents/host'
import { diskWriteIssue, onDiskStorageError } from './lib/disk-storage'
import { flushLocalSaves, getLocalSaveStatus, subscribeLocalSaveStatus } from './lib/persistence'
import { toast, useUiStore } from './lib/ui-store'
import { OVERVIEW_RULER_STYLES } from './lib/ruler-design'
import { bindDocumentLanguage, t } from './i18n'

initAppearance()
initAppZoom()
const stopLanguageSync = bindDocumentLanguage()
import.meta.hot?.dispose(stopLanguageSync)
let saveAlert: string | undefined
function clearSaveAlert() {
  if (saveAlert) useUiStore.getState().dismissToast(saveAlert)
  saveAlert = undefined
}
function showSaveAlert(conflict: boolean, retained: boolean) {
  if (!retained) {
    const message = t('storage.operationFailed')
    if (!useUiStore.getState().toasts.some(item => item.message === message)) toast('error', message, 8000)
    return
  }
  const issue = diskWriteIssue() ?? (conflict ? 'conflict' : 'unknown')
  const message = t(({ conflict: 'storage.canvasConflict', busy: 'storage.busy', offline: 'storage.offline',
    access: 'storage.access', full: 'storage.full', unknown: 'storage.writeFailed' } as const)[issue])
  if (useUiStore.getState().toasts.some(item => item.id === saveAlert && item.message === message)) return
  clearSaveAlert()
  saveAlert = toast('error', message, 0, issue === 'conflict' ? undefined : {
    label: t('common.retry'),
    run: () => { void flushLocalSaves().catch(() => showSaveAlert(getLocalSaveStatus() === 'conflict', true)) },
  })
}
const stopStorageAlerts = onDiskStorageError(showSaveAlert)
const stopSaveStatus = subscribeLocalSaveStatus(() => {
  if (!saveAlert) return
  const status = getLocalSaveStatus()
  if (status === 'saved') clearSaveAlert()
  else if ((status === 'failed' || status === 'conflict') && useUiStore.getState().toasts.some(item => item.id === saveAlert)) {
    showSaveAlert(status === 'conflict', true)
  }
})
import.meta.hot?.dispose(() => { stopStorageAlerts(); stopSaveStatus(); clearSaveAlert() })

// Embedded hosts expose their own session bridge and update check.
const dshApi = import.meta.env.VITE_DSH_BRIDGE as string | undefined
if (dshApi && !window.desktopSessions) installDshSessionsBridge(dshApi)
if (dshApi) void import('./lib/plugin-update').then((mod) => mod.bootPluginUpdateCheck(dshApi))
void ensureAgentHost()

// Local links can open a settings page or a comparison. They never apply or save.
function openSettingsLink() {
  if (isViewerMode || window.frameElement || useUiStore.getState().visualPreview) return
  const ui = useUiStore.getState()
  if (location.hash === '#demo-canvas/edit' || location.hash === '#settings/demo-canvas') ui.setApiKeyModalOpen(true, 'demoCanvas')
  else if (location.hash === '#settings/visual') ui.setApiKeyModalOpen(true, 'visual')
  else if (location.hash === '#settings/nodes') ui.setApiKeyModalOpen(true, 'nodes')
  else if (location.hash === '#settings/nodes/ruler') ui.setVisualPreview({ section: 'nodes' })
  else if (location.hash.startsWith('#settings/nodes/ruler/')) {
    const rulerPreset = OVERVIEW_RULER_STYLES.find(key => location.hash === '#settings/nodes/ruler/' + key)
    if (rulerPreset) ui.setVisualPreview({ section: 'nodes', rulerPreset })
    else if (location.hash === '#settings/nodes/ruler/reading' || location.hash === '#settings/nodes/ruler/highlight-index') {
      ui.setVisualPreview({ section: 'nodes' })
    } else return
  }
  else return
  history.replaceState(history.state, '', location.pathname + location.search)
}

if (isViewerMode) void bootViewer()
else {
  void bootProjects().then(openSettingsLink)
  if (navigator.storage?.persist) void navigator.storage.persist()
  void import('./lib/local-backup').then((m) => m.bootAutoBackup())
}
void import('./lib/update-check').then((m) => m.bootUpdateCheck())

window.addEventListener('hashchange', () => {
  if (window.location.hash.startsWith('#view=') !== isViewerMode) window.location.reload()
  else openSettingsLink()
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
