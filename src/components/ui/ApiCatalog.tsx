import { useState } from 'react';
import { ChevronRight, Search } from 'lucide-react';
import { useI18n, useT } from '../../i18n';
import { serviceCatalog, serviceName, usesPlanKey } from '../../lib/api-editor';
import type { ProviderPreset, RuntimeProvider } from '../../lib/runtime-providers';
import type { AgentRuntime } from '../../types';
import ConnectionLogo from './ConnectionLogo';

export default function ApiCatalog({ providers, runtime, select, standalone }: {
  providers: RuntimeProvider[]; runtime?: AgentRuntime; standalone?: boolean;
  select: (preset: ProviderPreset) => void;
}) {
  const t = useT();
  const lang = useI18n(s => s.lang);
  const [query, setQuery] = useState('');
  const visible = serviceCatalog(query, lang, providers, runtime);
  const full = providers.length >= 12;
  return <section className="connection-section connection-catalog" data-api-catalog>
    <div className="connection-heading">
      {!standalone && <h4 className="text-title font-semibold">{t('connections.apiAdd')}</h4>}
      <label data-editor-frame="field" className="connection-search">
        <Search size={15} aria-hidden />
        <input data-editor="embedded" type="search" autoComplete="off" value={query} aria-label={t('connections.apiFind')}
          placeholder={t('connections.apiFind')} onChange={event => setQuery(event.target.value)} />
      </label>
    </div>
    {full && <span className="text-ink-muted">{t('connections.sourceLimit')}</span>}
    <div className="api-services">
      {visible.map(preset => <button type="button" key={preset.id} data-api-preset={preset.id} disabled={full}
        onClick={() => select(preset)}>
        <ConnectionLogo source={preset.id} size={23} />
        <span className="api-service-title"><span className="font-medium">{serviceName(preset)}</span>
          {(usesPlanKey(preset) || preset.noKey) && <span className="text-meta text-ink-muted">
            {t(preset.noKey ? 'connections.local' : 'connections.subscriptionKey')}
          </span>}
        </span>
        <ChevronRight size={15} className="text-ink-muted" aria-hidden />
      </button>)}
    </div>
    {!visible.length && <span className="text-ink-muted">{t('connections.empty')}</span>}
  </section>;
}
