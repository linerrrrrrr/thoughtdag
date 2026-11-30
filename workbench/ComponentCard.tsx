import { useRef, useState, type ReactNode } from 'react';
import { ArrowUpRight, Check, Code2, Layers2, Link2, RotateCcw } from 'lucide-react';
import { bindingTokens, cards, useCatalogStyles, type CardId } from './catalog';
import { ruleIndex, storyLink, useRuleValues } from './navigation';
import { SourceEvidence } from './SourceEvidence';
import './workbench.css';

const sections = ['样式绑定', '交互与位置', '源码'] as const;
type Section = typeof sections[number];

export function ComponentCard({ cardId, scenario, children, inspection, previewUrl }: { cardId: CardId; scenario: string; children: ReactNode; inspection?: ReactNode; previewUrl?:string }) {
  const card = cards[cardId];
  useCatalogStyles();
  const [section, selectSection] = useState<Section>('样式绑定');
  const [focusedSource, setFocusedSource] = useState('');
  const [copyState, setCopyState] = useState<'ready' | 'copied' | 'manual'>('ready');
  const manualLink = useRef<HTMLInputElement>(null);
  const ruleValue = useRuleValues();
  const id = new URLSearchParams(location.search).get('id') || card.storyId;
  const link = storyLink(id);
  const sourceList = [...new Set([...card.sources, ...card.bindings.map(binding => binding.source)])];

  return <main className="wb-page" data-workbench-card={cardId}>
    <header className="wb-heading">
      <div className="wb-path"><Layers2 size={17} /> <a href={storyLink('component-directory--all')} target="_top">组件目录</a> <span>/</span> {card.group}</div>
      <a href={storyLink(ruleIndex)} target="_top" className="wb-index-link">规则索引 <ArrowUpRight size={16} /></a>
      <h1>{card.title}</h1>
      <p>{card.description}</p>
    </header>
    <div className="wb-columns">
      <section className="wb-specimen" aria-label="交互预览">
        <header className="wb-section-head"><h2>交互预览</h2>
          {previewUrl && <a className="wb-full-preview" href={previewUrl} target="_blank" rel="noreferrer">单独体验 ↗</a>}
          <button type="button" onClick={() => location.reload()}><RotateCcw size={15} /> 重置</button>
        </header>
        <div className="wb-stage">{children}</div>
        <footer className="wb-stage-footer"><span>当前样例 <strong>{scenario}</strong></span>
          {copyState === 'manual' && <input ref={manualLink} aria-label="可复制的样例链接" value={link} readOnly
            onFocus={event => event.currentTarget.select()} />}
          <a href={link} target="_top" onClick={async event => {
            if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            try { await navigator.clipboard.writeText(link); setCopyState('copied'); }
            catch { setCopyState('manual'); requestAnimationFrame(() => manualLink.current?.focus()); }
          }}>{copyState === 'copied' ? <Check size={15} /> : <Link2 size={15} />} {copyState === 'copied' ? '已复制链接' : '复制样例链接'}</a>
        </footer>
      </section>
      <section className="wb-inspector" aria-label="组件说明">
        <nav className="wb-tabs" aria-label="说明内容">{sections.map(name =>
          <button key={name} type="button" aria-pressed={section === name} onClick={() => {setFocusedSource(''); selectSection(name);}}>{name}</button>)}</nav>
        {section === '样式绑定' && <div className="wb-inspector-body">
          {inspection}
          {inspection && <h3 className="wb-static-title">源码中的样式规则</h3>}
          <table className="wb-bindings"><caption className="sr-only">组件部位的样式来源</caption>
            <thead><tr><th>部位 / 属性</th><th>样式来源</th><th>规则值</th></tr></thead>
            <tbody>{card.bindings.map(binding => <tr key={[binding.part,binding.property,binding.source].join('|')}>
              <td><strong>{binding.part}</strong><small>{binding.property}</small></td>
              <td>{bindingTokens(binding).length
                ? bindingTokens(binding).map(token => <a className="wb-token-link" key={token} href={storyLink(ruleIndex, token)} target="_top"><code>{token}</code></a>)
                : <span className="wb-local">局部样式</span>}</td>
              <td><code>{binding.token ? (ruleValue(binding.token) === '未定义' ? '随组件变化' : ruleValue(binding.token)) : binding.local}</code>
                {inspection && <button type="button" className="wb-binding-evidence" onClick={() => {setFocusedSource(binding.source); selectSection('源码');}}>查看出处</button>}</td>
            </tr>)}</tbody>
          </table>
          {inspection && !card.bindings.length && <p className="wb-empty">此部件的渲染函数没有直接声明字号、行高或圆角。可在上方检查预览中具体部位的继承规则和最终值。</p>}
        </div>}
        {section === '交互与位置' && <div className="wb-info wb-inspector-body">
          <h3>使用位置</h3><p>{card.hosts.join(' · ')}</p>
          <h3>交互行为</h3><ul>{card.interaction.map(text => <li key={text}>{text}</li>)}</ul>
          {card.placement && <>
            {card.placement.dock && <><h3>停靠区域</h3><p>{card.placement.dock.name}</p></>}
            <h3>自然位置</h3><p>{card.placement.natural}</p>
            {card.placement.difference && <p className="wb-note">{card.placement.difference}</p>}
            <h3>空间不足时</h3><p>{card.placement.fallback}</p>
            <h3>共存关系</h3><p>{card.placement.coexistence}</p>
          </>}
        </div>}
        {section === '源码' && <div className="wb-info wb-inspector-body"><h3><Code2 size={16} /> 实现与绑定出处</h3>
          {(focusedSource ? [focusedSource] : sourceList).map(source => <SourceEvidence key={source} source={source} expanded={!!focusedSource} />)}
        </div>}
      </section>
    </div>
  </main>;
}
