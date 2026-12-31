import { ChevronDown } from 'lucide-react';
import { fmt, useT } from '../../i18n';
import { describeModel } from '../../lib/use-models';
import type { useRecognitionChoice } from '../../lib/structure/use-recognition-choice';

export function RecognitionPickers({ choice, disabled = false, hintId }: {
  choice: ReturnType<typeof useRecognitionChoice>; disabled?: boolean; hintId?: string;
}) {
  const t = useT();
  const { range, model, automatic, unavailable, models, choices, setChoices, details } = choice;
  const modelTitle = t(range === 'chapter' ? 'structure.chapterModel' : 'structure.documentModel');
  const tip = [modelTitle, details, !model && t('chapterChat.autoContext')].filter(Boolean).join('\n');
  return <label className="st-picker st-model">
      <select data-editor="field" data-chat-model
        value={model} disabled={disabled || !models.length}
        data-tooltip={tip} aria-label={modelTitle}
        aria-describedby={hintId} onChange={e => setChoices({ ...choices, [range]: e.target.value })}>
        <option value="">{automatic ? fmt(t('structure.modelFirst'), { model: automatic.caption }) : t('structure.modelAuto')}</option>
        {unavailable && <option disabled value={model}>{fmt(t('structure.missingModel'), { model: describeModel(model) })}</option>}
        {models.map(item => <option key={item.id} value={item.id}>{item.caption}</option>)}
      </select>
      <ChevronDown size={14} aria-hidden />
    </label>;
}
