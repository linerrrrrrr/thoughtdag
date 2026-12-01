import { contentSelector, controlSelector, elementLabel, elementType } from './element-info';

const landmarks = 'article,section,aside,form,nav,main,[role=region],[role=toolbar],[role=dialog],[role=alertdialog],[role=menu],[role=listbox],[role=tablist],[role=tree]';
const readable = 'p,ul,ol,li,dl,dt,dd,tr,th,td,caption,figcaption,blockquote,pre,code,summary,time,kbd,mark';
const pageNames:Record<string,string> = {
  canvas:'综合画布页面',settings:'设置页面',template:'范式编辑页面',run:'范式运行页面',home:'首页',
};

export function productPageTitle(el:Element) {
  return el.localName === 'html' ? pageNames[el.getAttribute('data-wb-page-scene') ?? ''] : undefined;
}

export function frameHost(doc:Document) {
  try {
    const host = doc.defaultView?.frameElement;
    if (doc.documentElement?.hasAttribute('data-wb-page-scene') ||
        host?.matches('.pi-stage > iframe,.wb-product-frame,#storybook-preview-iframe')) return null;
    return host ?? null;
  } catch { return null; }
}

export function renderedParent(el:Element):Element | null {
  if (el.assignedSlot) return el.assignedSlot;
  if (el.parentElement) return el.parentElement;
  const tree = el.getRootNode();
  if ('host' in tree) return (tree as ShadowRoot).host;
  return frameHost(el.ownerDocument);
}

export function renderedChildren(el:Element):Element[] {
  if (el.localName === 'slot') {
    const assigned = (el as HTMLSlotElement).assignedElements({flatten:true});
    if (assigned.length) return assigned;
  }
  if (el.localName === 'iframe') {
    try {
      const inner = (el as HTMLIFrameElement).contentDocument;
      if (inner?.documentElement && frameHost(inner) === el) return [inner.documentElement];
    } catch { /* A cross-origin document is inspected as one embedded surface. */ }
  }
  return Array.from((el.shadowRoot ?? el).children);
}

// Text directly drawn by a layout element is independently readable. Icon
// paths, spacing wrappers, and inline formatting inherit an existing object.
export function hasReadableText(el:Element) {
  return el.namespaceURI === 'http://www.w3.org/1999/xhtml' &&
    Array.from(el.childNodes).some(node => node.nodeType === 3 && /[\p{L}\p{N}]/u.test(node.textContent ?? ''));
}

export function partSubject(el:Element) {
  if (el.localName === 'dd') {
    for (let term = el.previousElementSibling; term; term = term.previousElementSibling) {
      if (term.localName === 'dt') return term.textContent?.trim() || elementLabel(el);
      if (term.localName !== 'dd') break;
    }
  }
  const own = elementLabel(el);
  if (own) return own;
  if (el.matches(landmarks + ',table,figure')) {
    const caption = el.querySelector(':scope > :is(h1,h2,h3,h4,h5,h6,legend,figcaption,caption),:scope > header :is(h1,h2,h3,h4,h5,h6)');
    return caption?.textContent?.trim() ?? '';
  }
  return '';
}

export function isSemanticPart(el:Element) {
  if (el.matches(controlSelector)) return true;
  if (el.matches(contentSelector + ',' + readable + ',canvas,video,audio,table,figure')) return true;
  if (el.matches(landmarks + ',[aria-label],[aria-labelledby],[data-tooltip]')) return !!partSubject(el);
  return false;
}

export function namedPartTitle(el:Element, ownerTitle?:string) {
  const subject = partSubject(el);
  const type = elementType(el);
  if (el.localName === 'dd' && subject) return subject + '的值';
  if (el.localName === 'tr' && !subject) {
    const row = el as HTMLTableRowElement;
    const first = row.querySelector('th[scope="row"]') ?? row.cells[0];
    const text = first?.textContent?.trim().replace(/\s+/g,' ').slice(0,45);
    return '表格第 ' + (row.rowIndex + 1) + ' 行' + (text ? ' · ' + text : '');
  }
  if (type === '容器' && subject) return subject;
  // Native roles without captions (for example a header with an icon
  // button) get their identity from their actual containing component.
  if (subject && !elementLabel(el)) return subject + type;
  if (el.matches('video,audio,canvas')) {
    const media = el.localName === 'video' ? '视频' : el.localName === 'audio' ? '音频' : '绘图区';
    return subject || (ownerTitle ? ownerTitle + ' · ' + media : media);
  }
}

export function contentPartTitle(el:Element):string | undefined {
  if (el.matches('.node-question-composer')) return '节点提问输入区';
  if (el.matches('[data-conversation-question]')) return '已发送的问题';
  if (el.matches('.conversation-question-actions')) return '问题操作栏';
  if (el.matches('[data-conversation-split-question]')) return '问题阅读区';
  if (el.matches('[data-conversation-split-answer]')) return '回答阅读区';
  if (el.matches('.pdf-document-toolbar')) return 'PDF 阅读与标注工具栏';
  if (el.matches('[data-pdf-save]')) return '保存 PDF 标注按钮';
  if (el.matches('[data-pdf-save-status]')) return 'PDF 标注保存状态';
  if (el.matches('[data-pdf-page] .pdf-document-canvas')) return 'PDF 原页图像';
  if (el.matches('[data-pdf-page] .tdag-textlayer')) return 'PDF 可选文字层';
  if (el.matches('.pdf-document-page-wrap')) {
    const page = el.querySelector('[data-pdf-page]')?.getAttribute('data-page');
    if (page) return 'PDF 原文第 ' + page + ' 页';
  }
  if (el.matches('[data-pdf-annotation],[data-pdf-comment-pin]')) {
    const text = elementLabel(el);
    if (el.hasAttribute('data-pdf-comment-pin')) return 'PDF 页边批注按钮 · ' + text;
    const marks = el.parentElement?.querySelectorAll('[data-pdf-annotation]');
    const position = marks && marks.length > 1 ? '第 ' + (Array.from(marks).indexOf(el) + 1) + ' 段' : '';
    return 'PDF 正文标记' + position + ' · ' + text;
  }
}
