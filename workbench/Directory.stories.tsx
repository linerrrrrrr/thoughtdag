import { useState } from 'react';
import { Search } from 'lucide-react';
import { cards } from './catalog';
import { byKey } from './registered';
import { pageInspectorId, ruleIndex, storyLink } from './navigation';
import './workbench.css';

function Directory() {
  const [search,setSearch] = useState('');
  const [group,setGroup] = useState('');
  const entries = Object.entries(cards).sort((a,b) => a[1].title.localeCompare(b[1].title,'zh-CN'));
  const groups = [...new Set(entries.map(([,item]) => item.group))].sort((a,b) => a.localeCompare(b,'zh-CN'));
  const query = search.trim().toLowerCase();
  const matches = entries.filter(([key,item]) => (!group || item.group===group) &&
    [key,item.title,item.group,byKey.get(key)?.file ?? ''].some(term => term.toLowerCase().includes(query)));
  return <main className="wb-page" data-workbench-directory><header className="wb-heading">
    <h1>推进版组件目录</h1><nav className="wb-directory-links" aria-label="浏览方式">
      <a className="wb-index-link" href={storyLink(pageInspectorId)} target="_top">整页检查 ↗</a>
      <a className="wb-index-link" href={storyLink(ruleIndex)} target="_top">按样式规则查找 ↗</a></nav>
  </header>
  <div className="wb-directory-filters"><label className="wb-search"><Search size={16}/><input type="search" aria-label="搜索组件" value={search}
    onChange={e=>setSearch(e.target.value)} placeholder="搜索组件名、代码名或文件"/></label>
    <select aria-label="组件分组" value={group} onChange={e=>setGroup(e.target.value)}><option value="">所有分组</option>
      {groups.map(name=><option key={name}>{name}</option>)}</select><span>{matches.length} 张卡片</span></div>
  <div className="wb-directory-list">{matches.map(([key,item])=><a href={storyLink(item.storyId)} target="_top" key={key}>
    <small>{item.group}</small><strong>{item.title}</strong><code>{byKey.get(key)?.symbol ?? key}</code>
  </a>)}</div>
  </main>;
}
export default {id:'component-directory',title:'目录/全部组件'};
export const All = {name:'查找组件',render:Directory};
