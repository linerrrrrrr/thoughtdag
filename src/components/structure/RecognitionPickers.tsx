import { BookOpen, ChevronDown, Cpu } from 'lucide-react';
import { fmt, useT } from '../../i18n';
import { describeModel } from '../../lib/use-models';
import type { useRecognitionChoice } from '../../lib/structure/use-recognition-choice';

export function RecognitionPickers({ choice, chat = false, disabled = false }: {
  choice: ReturnType<typeof useRecognitionChoice>; chat?: boolean; disabled?: boolean;
}) {
  const t = useT();
  const { scope, canLimit, partial, choose, range, model, automatic, unavailable, models, choices, setChoices, details } = choice;
  const modelTitle = t(range === 'chapter' ? 'structure.chapterModel' : 'structure.documentModel');
  return <>
    {canLimit || partial ? <label className="st-picker st-scope">
      <BookOpen size={16} aria-hidden />
      <select data-editor="field" data-structure-scope={!chat || undefined} data-chat-scope={chat || undefined}
        disabled={disabled} value={partial ? scope?.id || '-' : ''} aria-label={t('structure.scope')}
        data-tooltip={partial ? scope?.title : t('structure.scope')} onChange={e => choose(!!e.target.value)}>
        <option value="">{t('structure.file')}</option>
        <option value={scope?.id || '-'} disabled={!canLimit}>{scope?.title || t('chapterChat.pickChapter')}</option>
      </select>
      <ChevronDown size={14} aria-hidden />
    </label> : <span className="st-scope"><BookOpen size={16} aria-hidden />{t('structure.file')}</span>}
    <label className="st-picker st-model">
      <Cpu size={16} aria-hidden />
      <select data-editor="field" data-structure-model={!chat || undefined} data-chat-model={chat || undefined}
        value={model} disabled={disabled || !models.length}
        data-tooltip={details ? modelTitle + '\n' + details : undefined} aria-label={modelTitle}
        aria-describedby={chat ? "st-chat-hint" : "st-model-hint"} onChange={e => setChoices({ ...choices, [range]: e.target.value })}>
        <option value="">{automatic ? fmt(t('structure.modelFirst'), { model: automatic.caption }) : t('structure.modelAuto')}</option>
        {unavailable && <option disabled value={model}>{fmt(t('structure.missingModel'), { model: describeModel(model) })}</option>}
        {models.map(item => <option key={item.id} value={item.id}>{item.caption}</option>)}
      </select>
      <ChevronDown size={14} aria-hidden />
    </label>
  </>;
}
