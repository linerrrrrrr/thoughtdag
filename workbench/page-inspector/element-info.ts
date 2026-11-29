export const controlSelector = 'button,a[href],input:not([type=hidden]),textarea,select,summary,[contenteditable=true],[role=button],[role=switch],[role=checkbox],[role=radio],[role=tab],[role=option],[role^=menuitem]';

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

export function elementLabel(el:Element) {
  const doc = el.ownerDocument;
  const labelledBy = el.getAttribute('aria-labelledby')?.split(/\s+/).map(id=>doc.getElementById(id)?.textContent).join(' ').trim();
  const text = labelledBy || el.getAttribute('aria-label') || el.getAttribute('data-tooltip') ||
    el.getAttribute('title') || el.getAttribute('alt') || el.getAttribute('placeholder') ||
    el.querySelector('.draft-source-option-name > :first-child')?.textContent ||
    (el as HTMLInputElement).labels?.[0]?.textContent || (el as HTMLElement).innerText;
  return text?.replace(/\s+/g,' ').trim().slice(0,80) ?? '';
}

export function elementType(el:Element) {
  const role = el.getAttribute('role') ?? el.localName;
  switch (role) {
    case 'a': return '链接';
    case 'input': return el.getAttribute('type') === 'checkbox' ? '复选框' : '输入框';
    case 'textarea': return '文本输入框';
    case 'select': return '下拉选择器';
    case 'switch': return '开关';
    case 'checkbox': return '复选框';
    case 'radio': return '单选按钮';
    case 'tab': return '标签页';
    case 'option': return '选项';
    case 'menuitem': case 'menuitemcheckbox': case 'menuitemradio': return '菜单项';
    case 'button': return '按钮';
    case 'summary': return '展开按钮';
    case 'img': return '图片';
    case 'iframe': return '嵌入文档';
    case 'h1': case 'h2': case 'h3': case 'heading': return '标题';
    default: return el.matches('[contenteditable=true]') ? '编辑区' : '界面组件';
  }
}
