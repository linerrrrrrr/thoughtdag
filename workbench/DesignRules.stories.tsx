import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { ArrowUpRight, Search, SlidersHorizontal } from 'lucide-react';
import { bindingsForToken, cards, tokens } from './catalog';
import { storyLink, useRuleValues } from './navigation';
import { SourceEvidence } from './SourceEvidence';
import './workbench.css';
import styles from 'virtual:workbench-style-registry';

function RuleIndex({ token }: { token: string }) {
  const ruleValue = useRuleValues();
  const [query, setQuery] = useState('');
  const [selection, setSelection] = useState(token);
  const search = query.trim().toLowerCase();
  const matches = tokens.filter(name => name.includes(search) || bindingsForToken(name).some(use =>
    [cards[use.cardId].title, use.part, use.property].some(label => label.toLowerCase().includes(search))));
  const active = matches.includes(selection) ? selection : matches[0];
  const uses = active ? bindingsForToken(active) : [];
  return <main className="wb-page" data-workbench-rules>
    <header className="wb-heading">
      <div className="wb-path"><SlidersHorizontal size={17} /> 设计系统 <span>/</span> 样式绑定</div>
      <a className="wb-index-link" href={storyLink('component-directory--all')} target="_top">组件目录 ↗</a>
      <h1>规则索引</h1>
      <p>从一个设计令牌查看哪些已登记的组件和部位使用了它。</p>
    </header>
    <div className="wb-rule-layout">
      <section className="wb-rule-list" aria-label="设计令牌">
        <label className="wb-search"><Search size={17} /><input value={query} onChange={event => setQuery(event.target.value)}
          type="search" aria-label="查找规则或部件" placeholder="查找规则或部件" /></label>
        {matches.map(name => <button key={name} type="button" aria-pressed={name === active} onClick={() => setSelection(name)}>
          <code>{name}</code>
        </button>)}
        {!active && <p className="wb-empty">没有匹配的规则。</p>}
      </section>
      {active && <section className="wb-rule-detail" aria-label="规则使用位置">
        <header><h2><code>{active}</code></h2><span>规则值 <code>{ruleValue(active) === '未定义' ? (styles.definitions[active]?.[0]?.value ?? '由所在组件设置') : ruleValue(active)}</code></span></header>
        <table className="wb-bindings"><thead><tr><th>组件卡片</th><th>部位</th><th>属性</th></tr></thead>
          <tbody>{uses.map((use,i) => <tr key={use.cardId + use.part + use.property + i}>
            <td><a href={storyLink(cards[use.cardId].storyId)} target="_top">{cards[use.cardId].title} <ArrowUpRight size={14} /></a></td>
            <td>{use.part}</td><td>{use.property}</td>
          </tr>)}</tbody>
        </table>
        {styles.definitions[active]?.map(def => <SourceEvidence key={def.source} source={def.source} />)}
      </section>}
    </div>
  </main>;
}

const meta = {
  id: 'design-rules',
  title: '设计系统/规则索引',
  component: RuleIndex,
  args: { token: '--radius-control' },
} satisfies Meta<typeof RuleIndex>;
export default meta;
export const Index: StoryObj<typeof meta> = { name: '按规则查组件' };
