import { useId, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { useUiStore } from '../../lib/ui-store';
import { useInlineEditDismiss } from '../../lib/use-inline-edit-dismiss';
import { useSessionDraft } from '../../lib/use-session-draft';
import { judgeSelfTest, storedOpenRouterKey, judgeConfigured, judgeTripped, effectiveProvider, type JudgeProviderId, type JudgeResult } from '../../lib/judge';
import { useT, fmt, type MessageKey } from '../../i18n';
import './JudgeSettings.css';

const PROVIDERS: JudgeProviderId[] = ['openrouter', 'typesafe', 'cloudflare', 'custom', 'llm'];
const MODEL_DRAFT = 'settings:judge:custom-model';
const fieldStyle = 'settings-field-control min-h-8 rounded-control border border-line bg-wash px-2 py-1 text-control text-ink focus-visible:outline-accent';

export default function JudgeSettings() {
  const enabled = useUiStore(state => state.judge.provider !== 'off');
  return <div hidden={!enabled} className="settings-section-divider" data-judge-settings data-judge-on={enabled ? 'on' : 'off'}>
    {enabled && <JudgeSources />}
  </div>;
}

function JudgeSources() {
  const t = useT();
  const formId = useId();
  const judgeCfg = useUiStore((s) => s.judge);
  const setJudge = useUiStore((s) => s.setJudge);
  const [model, setModel] = useSessionDraft(MODEL_DRAFT, judgeCfg.customModel);
  const [editingModel, setEditingModel] = useState(false);
  const modelRow = useRef<HTMLDivElement>(null);
  const modelChanged = judgeCfg.provider === 'custom' && model !== judgeCfg.customModel;
  const finishModelEdit = () => {
    useUiStore.getState().setDraft(MODEL_DRAFT, '');
    setEditingModel(false);
  };
  const { onBlur: onModelBlur } = useInlineEditDismiss({
    active: editingModel && modelChanged, ref: modelRow, restoreFocus: false,
    onOutside: () => setEditingModel(false), onCancel: finishModelEdit,
  });
  const [testing, setTesting] = useState(false);
  const [test, setTest] = useState<{ ok: true; r: JudgeResult } | { ok: false; error: string } | null>(null);
  const storedKey = storedOpenRouterKey();
  const configured = judgeConfigured(judgeCfg);
  const effective = effectiveProvider(judgeCfg);
  const tripped = judgeTripped();

  const runTest = async () => {
    setTesting(true); setTest(null);
    try {
      const r = await judgeSelfTest(judgeCfg);
      if (useUiStore.getState().judge === judgeCfg) setTest({ ok: true, r });
    } catch (e) {
      if (useUiStore.getState().judge === judgeCfg) setTest({ ok: false, error: e instanceof Error ? e.message : String(e) });
    }
    finally { setTesting(false); }
  };

  const field = (label: MessageKey, value: string, onChange: (v: string) => void, extra: { placeholder?: string; secret?: boolean; hint?: string } = {}) => (
    <div className="settings-field-row">
      <div>
        <label htmlFor={`${formId}-${label}`} className="settings-field-title">{t(label)}</label>
        {extra.hint && <p id={`${formId}-${label}-hint`} className="settings-field-hint">{extra.hint}</p>}
      </div>
      <input data-editor="field"
        id={`${formId}-${label}`}
        aria-describedby={extra.hint ? `${formId}-${label}-hint` : undefined}
        type={extra.secret ? 'password' : 'text'}
        value={value}
        onChange={(e) => { onChange(e.target.value); setTest(null); }}
        placeholder={extra.placeholder}
        spellCheck={false}
        autoComplete="off"
        className="settings-field-control font-mono"
      />
    </div>
  );
  const providerLabel = (p: JudgeProviderId) => t(`judge.provider.${p}`);
  const usingStored = effective === 'openrouter' && !judgeCfg.openrouterKey && !!storedKey;

  return (
    <div className="settings-field-section judge-fields" data-judge-body data-judge-effective={effective}>
      <div className="settings-field-row">
        <div>
          <label htmlFor={`${formId}-provider`} className="settings-field-title">{t('judge.providerLabel')}</label>
          {judgeCfg.provider === 'llm' && <p id={`${formId}-llm-hint`} className="settings-field-hint">{t('judge.llmHint')}</p>}
        </div>
        <select id={`${formId}-provider`} aria-describedby={judgeCfg.provider === 'llm' ? `${formId}-llm-hint` : undefined}
          value={judgeCfg.provider === 'none' ? 'openrouter' : judgeCfg.provider}
          onChange={(e) => { setJudge({ provider: e.target.value as JudgeProviderId }); setTest(null); }}
          className={fieldStyle} data-judge-provider>
          {PROVIDERS.map((p) => <option key={p} value={p}>{providerLabel(p)}</option>)}
        </select>
      </div>
      {(judgeCfg.provider === 'openrouter' || judgeCfg.provider === 'none') && field('judge.key', judgeCfg.openrouterKey || storedKey,
        (v) => setJudge({ openrouterKey: v, provider: 'openrouter' }), {
          secret: true, placeholder: 'sk-or-…', hint: usingStored ? t('judge.openrouterStored') : t('judge.openrouterHint'),
        })}
      {judgeCfg.provider === 'typesafe' && field('judge.key', judgeCfg.typesafeKey,
        (v) => setJudge({ typesafeKey: v }), { secret: true, hint: t('judge.typesafeHint') })}
      {judgeCfg.provider === 'cloudflare' && (<>
        {field('judge.account', judgeCfg.cloudflareAccount, (v) => setJudge({ cloudflareAccount: v }))}
        {field('judge.token', judgeCfg.cloudflareToken, (v) => setJudge({ cloudflareToken: v }), { secret: true, hint: t('judge.cloudflareHint') })}
      </>)}
      {judgeCfg.provider === 'custom' && (<>
        {field('judge.url', judgeCfg.customUrl, (v) => setJudge({ customUrl: v }), { placeholder: 'http://127.0.0.1:8000/v1/systemone', hint: t('judge.urlHint') })}
        <div className="settings-field-row" ref={modelRow} onBlur={onModelBlur} onFocus={() => setEditingModel(true)}>
          <div>
            <label htmlFor={`${formId}-model`} className="settings-field-title">{t('judge.model')}</label>
            <p id={`${formId}-model-hint`} className="settings-field-hint">{t('judge.modelHint')}</p>
          </div>
          <div className="flex items-center gap-2">
            <input data-editor="field" id={`${formId}-model`} aria-describedby={`${formId}-model-hint`} type="text"
              value={model} placeholder="jev-latest" spellCheck={false} autoComplete="off"
              className="settings-field-control font-mono"
              onChange={e => {
                if (e.target.value === judgeCfg.customModel) finishModelEdit();
                else { setEditingModel(true); setModel(e.target.value); }
                setTest(null);
              }} />
            <button type="button" disabled={!modelChanged}
              className="min-h-8 shrink-0 rounded-control bg-accent/10 px-3 py-1 text-control text-accent hover:bg-accent/20 disabled:opacity-50"
              onClick={() => { setJudge({ customModel: model.trim() }); finishModelEdit(); setTest(null); }}>
              {t('common.save')}
            </button>
          </div>
        </div>
        {field('judge.keyOptional', judgeCfg.customKey, (v) => setJudge({ customKey: v }), { secret: true })}
      </>)}
      <div className="flex flex-wrap items-center justify-end gap-2 [overflow-wrap:anywhere]" aria-live="polite">
        {testing && !test && <span className="text-control text-ink-faint">{t('judge.checking')}</span>}
        {test && !modelChanged && (test.ok
          ? <span className="text-control text-ink-muted font-mono" data-judge-test-result>{fmt(t('judge.available'), { model: test.r.model || providerLabel(test.r.provider), ms: test.r.ms, c: t(test.r.calibrated ? 'judge.calibrated' : 'judge.uncalibrated') })}</span>
          : <span className="text-control text-danger" data-judge-test-result>{fmt(t('judge.unavailable'), { e: test.error })}</span>)}
        {tripped && <span className="text-control text-amber-600" data-judge-tripped>{fmt(t('judge.trippedNow'), { s: Math.max(1, Math.round((tripped.until - Date.now()) / 1000)) })}</span>}
        <button type="button" onClick={() => void runTest()} disabled={testing || !configured || modelChanged} className="min-h-8 text-control px-3 py-1 rounded-control bg-accent/10 text-accent hover:bg-accent/20 disabled:opacity-50 flex items-center gap-1.5" data-judge-test>
          {testing && <Loader2 size={14} className="animate-spin" aria-hidden="true" />} {t('judge.test')}
        </button>
      </div>
    </div>
  );
}
