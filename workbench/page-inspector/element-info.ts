const controlRoles = ['button','link','switch','checkbox','radio','tab','option','slider','spinbutton',
  'combobox','textbox','searchbox','menuitem','menuitemcheckbox','menuitemradio'];
export const controlSelector = ['button','a[href]','input:not([type=hidden])','textarea','select','summary',
  '[contenteditable=true]','[contenteditable=""]','[role=separator][aria-valuenow]',...controlRoles.map(role => `[role="${role}"]`)].join(',');
const headingSelector = 'h1,h2,h3,h4,h5,h6,[role=heading]';
const groupSelector = 'fieldset,[role=group][aria-labelledby],[role=group][aria-label],[role=radiogroup]';
// These surfaces carry an identity of their own even when they have no action.
export const contentSelector = [headingSelector,groupSelector,'header','label','legend','output','img','[role=img]','iframe',
  '.react-flow__node .markdown-body :is(p,li,mark)'].join(',');

// Convert a nested document's CSS pixels to the inspected page's viewport.
// Frame borders and scaling mirror the inverse transform used for hit testing.
export function boundsInPreview(element: Element, preview: Document, rect = element.getBoundingClientRect()): DOMRect {
  if (element.ownerDocument === preview) return rect;
  let {x,y,width,height} = rect;
  let doc = element.ownerDocument;
  while (doc !== preview) {
    const frame = doc.defaultView?.frameElement as HTMLIFrameElement | null;
    if (!frame?.offsetWidth || !frame.offsetHeight) break;
    const outer = frame.getBoundingClientRect();
    const scaleX = outer.width / frame.offsetWidth;
    const scaleY = outer.height / frame.offsetHeight;
    x = outer.left + (frame.clientLeft + x) * scaleX;
    y = outer.top + (frame.clientTop + y) * scaleY;
    width *= scaleX;
    height *= scaleY;
    doc = frame.ownerDocument;
  }
  return new DOMRect(x,y,width,height);
}

const types: Record<string,string> = {
  a:'链接', link:'链接', button:'按钮', summary:'展开按钮', switch:'开关', checkbox:'复选框',
  radio:'单选按钮', slider:'滑块', separator:'分隔线', spinbutton:'数字输入框', textbox:'文本输入框', searchbox:'搜索框',
  textarea:'多行输入框', select:'下拉选择器', combobox:'组合框', option:'选项', tab:'标签页',
  menuitem:'菜单项', menuitemradio:'单选菜单项', menuitemcheckbox:'复选菜单项',
  group:'控件组', radiogroup:'单选组', fieldset:'字段组', label:'标签', legend:'分组标题',
  output:'当前值', header:'标题行', footer:'底栏', nav:'导航栏', toolbar:'工具栏',
  section:'分区', region:'分区', main:'主区域', aside:'侧栏', menu:'菜单', dialog:'对话框',
  img:'图片', svg:'图形', figure:'图表', figcaption:'图表标题', iframe:'嵌入文档',
  status:'状态', progressbar:'进度条', p:'段落', ul:'列表', ol:'列表', list:'列表', li:'列表项', listitem:'列表项', mark:'高亮片段',
  dl:'属性列表', dt:'属性名', dd:'属性值', table:'表格', tr:'表格行', th:'表头', td:'单元格', caption:'表格标题',
  pre:'代码块', code:'代码', blockquote:'引用', time:'时间', kbd:'按键', form:'表单', article:'文章',
};
const inputTypes: Record<string,string> = {
  range:'滑块', number:'数字输入框', checkbox:'复选框', radio:'单选按钮', search:'搜索框',
  color:'颜色选择器', file:'文件选择器', password:'密码输入框', date:'日期选择器',
  button:'按钮', submit:'提交按钮', reset:'重置按钮',
};
export function elementType(el:Element): string {
  const role = el.getAttribute('role');
  if (role && Object.hasOwn(types,role)) return types[role];
  if (el.matches(headingSelector)) return '标题';
  if (el.localName === 'input') return inputTypes[(el as HTMLInputElement).type] ?? '输入框';
  if (el.matches('[contenteditable=true],[contenteditable=""]')) return '编辑区';
  if (Object.hasOwn(types,el.localName)) return types[el.localName];
  return directText(el) ? '文本' : '容器';
}

function directText(el:Element) {
  return Array.from(el.childNodes).filter(node => node.nodeType === Node.TEXT_NODE)
    .map(node => node.textContent?.trim()).filter(Boolean).join(' ');
}

// A wrapping label may also contain a select with dozens of options, or a live value.
function captionText(el:Element): string {
  return Array.from(el.childNodes, node => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
    if (node.nodeType !== Node.ELEMENT_NODE) return '';
    const child = node as Element;
    return child.matches(controlSelector + ',output,svg,[hidden],[aria-hidden=true]') ? '' : captionText(child);
  }).join('');
}

function references(el:Element, attribute:string) {
  const root = el.getRootNode() as Document | ShadowRoot;
  const ids = el.getAttribute(attribute)?.match(/\S+/g) ?? [];
  return ids.map(id => root.getElementById?.(id)).filter((ref): ref is HTMLElement => !!ref);
}

function fieldName(el:Element) {
  const labels = (el as HTMLInputElement).labels;
  return references(el,'aria-labelledby').map(captionText).join(' ').trim()
    || el.getAttribute('aria-label') || (labels && Array.from(labels,captionText).join(' ').trim())
    || el.getAttribute('alt') || el.getAttribute('title') || el.getAttribute('data-tooltip')
    || el.getAttribute('placeholder') || '';
}

export function elementLabel(el:Element): string {
  let name = fieldName(el);
  if (!name && el.localName === 'output') name = references(el,'for').map(fieldName).filter(Boolean).join('、');
  if (!name && el.matches('header,fieldset')) {
    const heading = el.querySelector(el.localName === 'fieldset' ? ':scope > legend' : headingSelector + ',label');
    if (heading) name = captionText(heading);
  }
  if (!name && el.matches('button[data-draft-model-source]')) {
    // A current/default badge describes state, not the connection's name.
    const title = el.querySelector('.draft-source-option-name > :first-child');
    if (title) name = directText(title);
  }
  if (!name && !el.matches('input,select,textarea,output,[contenteditable=true],[contenteditable=""]')) {
    name = el.matches([controlSelector,headingSelector,'label,legend,figcaption,p,li,mark'].join(','))
      ? captionText(el) : directText(el);
  }
  return name.replace(/\s+/g,' ').trim();
}

export function elementTitle(el:Element, ownerTitle?:string): string {
  const type = elementType(el);
  const subject = elementLabel(el);
  const group = el.parentElement?.closest(groupSelector);
  const groupName = group && elementLabel(group);
  if (subject) {
    if (el.matches('[role=listitem][aria-label]')) return subject;
    if (type === '文本' || el.matches('p,li,mark')) {
      const excerpt = subject.length > 80 ? subject.slice(0,79).trimEnd() + '…' : subject;
      return type + ' · ' + excerpt;
    }
    const title = subject.endsWith(type) ? subject : subject + type;
    // A choice such as "默认" or a slider embedded in a named chart is
    // meaningful outside that surface only with the field or chart name.
    return groupName && !subject.includes(groupName) && el.matches(controlSelector)
      ? groupName + ' · ' + title : title;
  }
  if (type === '容器') {
    const fields = Array.from(el.children).filter(child => child.matches('input:not([type=hidden]),select,textarea'));
    if (fields.length === 1 && fieldName(fields[0])) return elementTitle(fields[0]) + type;
  }
  const context = groupName || ownerTitle;
  return context ? context + ' · ' + type : type;
}
