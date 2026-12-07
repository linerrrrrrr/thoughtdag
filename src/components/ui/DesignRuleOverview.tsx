import { useI18n, useT } from '../../i18n';
import { ruleFamilies, ruleScenes, type RuleFamily, type RuleScene } from '../../lib/design-rule-families';
import { PropertyOverviewMap } from '../PropertyOverviewMap';
import './DesignRuleOverview.css';

export default function DesignRuleOverview({ scene, onScene, onOpen }: {
  scene: RuleScene; onScene: (scene: RuleScene) => void; onOpen: (family: RuleFamily) => void;
}) {
  const t = useT();
  const lang = useI18n(state => state.lang);
  const scenes = { node: t('canvasType.scene.node'), canvas: t('canvasType.scene.canvas'), interface: t('canvasType.scene.interface') };
  const families = Object.fromEntries(Object.entries(ruleFamilies).map(([id, family]) => [id, family.label[lang]])) as Record<RuleFamily, string>;
  return <div data-rule-overview={scene}>
    <PropertyOverviewMap scene={scene} families={ruleScenes} onScene={onScene} onOpen={onOpen}
      labels={{ title: t('canvasType.overview'), scope: t('canvasType.diagram'), scenes, sceneDescriptions: scenes,
        families, hint: t('canvasType.mapHint') }}
      sample={{
        node: { conversation: t('detail.full'), bodyLead: t('canvasType.previewQuestion'),
          bodyLines: [t('canvasType.previewAnswer'), ''], summaryTitle: t('canvasType.sampleFile'), summaryExcerpt: t('canvasType.sampleAnswerShort') },
        canvas: { sourceTitle: t('canvasType.sampleFrame'), sourceDescription: t('canvasType.sampleFile'),
          noteTitle: t('canvasFunction.note'), targetTitle: t('canvasType.edgeMerge'), targetLines: [t('canvasType.sampleConnection'), ''] },
        interface: { displayLabel: t('detail.global'), displayValue: t('detail.auto'), inputLabel: t('connectionLayout.enabled'),
          inputValue: t('canvasFunction.fixed'), items: [{ title: t('canvasType.sampleFile'), detail: t('canvasFunction.note') },
            { title: t('canvasType.previewQuestion'), detail: t('canvasType.previewAnswer') }], baseline: 'Aa' },
      }} />
  </div>;
}
