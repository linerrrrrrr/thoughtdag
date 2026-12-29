import { useT } from '../../i18n';
import { useAppearance } from '../../lib/appearance';
import { useUiStore } from '../../lib/ui-store';
import { CanvasAppearanceChoices, NodeShadowChoices } from '../CanvasPreferences';

export default function VisualPreferences() {
  const t = useT();
  const lighting = useAppearance(state => state.lighting);
  const paper = useAppearance(state => state.paper);
  const nodeShadow = useAppearance(state => state.nodeShadow);
  const selectionShadow = useAppearance(state => state.selectionShadow);
  const openPreview = useUiStore(state => state.setVisualPreview);
  return <div className="min-w-0" data-visual-preferences>
    <section className="settings-field-section" data-visual-theme>
      <h4 className="text-title font-semibold">{t('visualSettings.themeGroup')}</h4>
      <CanvasAppearanceChoices lighting={lighting} paper={paper}
        onLighting={useAppearance.getState().setLighting} onPaper={useAppearance.getState().setPaper} />
      <div className="flex justify-end" data-visual-theme-actions>
        <button type="button" data-button="secondary" data-preview-settings="general"
          onClick={() => openPreview({ section: 'general' })}>
          {t('visualSettings.previewTheme')}
        </button>
      </div>
    </section>
    <section className="settings-field-section" data-visual-effects>
      <h4 className="text-title font-semibold">{t('visualSettings.effectsGroup')}</h4>
      <NodeShadowChoices nodeShadow={nodeShadow} selectionShadow={selectionShadow}
        onNodeShadow={next => openPreview({ section: 'visual', nodeShadow: next })}
        onSelectionShadow={next => openPreview({ section: 'visual', selectionShadow: next })} />
      <p className="text-control text-ink-muted" data-visual-scope>{t('visualSettings.scope')}</p>
      <div className="flex justify-end" data-visual-actions>
        <button type="button" data-button="primary" data-open-visual-preview
          onClick={() => openPreview({ section: 'visual' })}>
          {t('visualSettings.open')}
        </button>
      </div>
    </section>
  </div>;
}
