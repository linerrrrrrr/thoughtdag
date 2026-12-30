import { chromium } from 'playwright-core';
import { existsSync } from 'node:fs';
import { algebra, essays } from './books.mjs';
import { modes } from './labels.mjs';
import { documentRows, markContinuations } from '../../../src/lib/structure/pdf-layout.ts';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
const style = `
@page { size: 640px 804px; margin:0 }
* { box-sizing:border-box } body {margin:0; color:#1f2c3c; font:18px/1.85 "Microsoft YaHei",sans-serif}
article {height:804px; width:640px; padding:44px 52px; position:relative; break-after:page; overflow:hidden}
article:last-child {break-after:auto}
header,footer {display:flex;align-items:center;justify-content:space-between; font:14px "Microsoft YaHei";color:#63748b;}
header {border-bottom:1px solid #bbc8d9; padding-bottom:14px; margin-bottom:30px}
footer {position:absolute; left:52px;right:52px;bottom:30px; color:#7e8896}
h1,h2,h3 {line-height:1.4; margin:0 0 14px; font-weight:700}
h1 {font-size:26px;color:var(--ink)}
h2 {font-size:22px;margin-top:22px}
h3 {font-size:19px;margin-top:16px}
p {margin:0 0 12px} .lead {color:#485363; font-size:17px}
aside {background:var(--tint);font-size:16px;padding:11px 15px;border-left:3px solid var(--ink);margin-top:18px}
figure {background:var(--tint);color:var(--ink);font:italic 23px Cambria,"Microsoft YaHei";text-align:center;padding:18px;margin:16px 0;}
div {border-bottom:1px solid #e4e8ee;padding:4px 0;display:flex;justify-content:space-between;font-size:17px;line-height:1.65}
svg {display:block;margin:30px auto 28px} b {color:var(--ink)}
`;
const normal = s => s.replace(/\s/g, '').normalize('NFKC');
async function makeBook(browser, book) {
  const entries = [], pages = [], literary = book.id === 'essays';
  const heading = (item, level) => {
    const {id,title,tag,titleShort,depth,role,special} = item;
    entries.push({id,title,tag,titleShort,depth,role,special,page:pages.length+1});
    return '<h'+level+'>'+title+'</h'+level+'>';
  };
  const add = (title, html) => pages.push('<article><header><b>'+book.name+'</b><span>'+title+'</span></header>'+html+
    '<footer><span>ThoughtDAG　 /　演示节选</span><span>'+String(pages.length+1).padStart(2,'0')+'</span></footer></article>');
  const prose = text => '<p>'+text+'</p>';
  const toc = book.parts.flatMap(([part,chs])=>chs.map(c=>c.title));
  add('卷首', heading(book.intro,1)+prose(book.intro.copy)+prose(book.intro.detail)+'<h2>目录</h2>'+toc.map(t=>'<div>'+t+'</div>').join(''));
  for (const [part, chapters] of book.parts) {
    add('分篇', heading(part,1)+prose(part.note)+chapters.map(c=>'<h2>'+c.title+'</h2>'+c.children.map(s=>'<div>'+s.title+'</div>').join('')).join(''));
    for (const c of chapters) for (const [i,s] of c.children.entries()) {
      const sub = (title,n) => title ? heading({id:s.id+'-'+n,title,tag:n===1?'（一）':'（二）',depth:4,role:'sub'},3) : '';
      const top = i===0 ? heading(c,1)+'<p class="lead">'+c.intro+'</p>' : '';
      const content = top+heading(s,2)+sub(s.sub,1)+prose(s.copy)+sub(s.second,2)+prose(s.detail)+
        '<figure>'+s.example+'</figure>'+(s.aside?'<aside>'+s.aside+'</aside>':'');
      add(i===0?part.title:c.title,content);
    }
  }
  add('卷末',heading(book.end,1)+prose(book.end.copy)+prose(book.end.detail));
  const page = await browser.newPage({locale:'zh-CN'});
  await page.setContent('<!DOCTYPE html><html lang="zh"><meta charset="utf-8"><style>'+style+'</style><body style="--ink:'+
    (literary?'#226657;--tint:#ecf5f1':'#305584;--tint:#eff4fb')+'">'+pages.join('')+'</body></html>');
  const overflow = await page.evaluate(()=>Array.from(document.querySelectorAll('article')).flatMap((a,i)=>
    a.querySelector('footer').previousElementSibling.getBoundingClientRect().bottom>a.querySelector('footer').getBoundingClientRect().top-8?[i+1]:[]));
  if (overflow.length) throw Error('Page overflow '+overflow.join(','));
  const bytes = await page.pdf({preferCSSPageSize:true,printBackground:true});
  await page.close();
  const pdf = await getDocument({data:new Uint8Array(bytes),isEvalSupported:false,useSystemFonts:true}).promise;
  if(pdf.numPages!==pages.length) throw Error('Unexpected page count');
  const rows=[],pageRatios=[];
  for await(const {batch} of documentRows(pdf,new AbortController().signal)) {
    for(const {lines,ratio} of batch) {rows.push(...lines);pageRatios.push(ratio);}
  }
  await pdf.destroy();
  const indices=entries.map(item=>{
    const index=rows.findIndex(r=>r.line.page===item.page && normal(r.text)===normal(item.title));
    if(index<0)throw Error('Missing title '+item.title+' '+rows.filter(r=>r.line.page===item.page).map(r=>r.text).join('/'));
    return index;
  });
  markContinuations(rows,new Set(indices));
  const lines=[];
  let body='';
  for(const row of rows) {
    // Running heads, page footers and the document name are not chapter text.
    if(row.line.y<.095||row.line.y>.935) continue;
    row.start=body.length;lines.push({start:body.length,...row.line});
    body+=row.text+'\n';
  }
  const sections=entries.map(({id,title,depth},i)=>({id,title,depth,start:rows[indices[i]].start,source:'file'}));
  if(sections.some(s=>s.start===undefined))throw Error('Invalid title position');
  const id=book.id;
  const file={id,name:book.name+'.pdf',type:'application/pdf',size:bytes.length,content:bytes.toString('base64'),
    numPages:pages.length,extractedText:body,readingStructure:{version:1,revision:['pdf',id,bytes.length].join('|'),body,sections,lines,pageRatios}};
  const node={id,type:'thought',dragHandle:'.drag-handle',position:{x:0,y:0},width:666,height:726,data:{
    question:'',response:'',responses:[],responseIndex:-1,isCollapsed:false,isEditing:false,isEditingResponse:false,isLoading:false,
    tokenCount:0,highlights:[],highlightMode:'tag',attachments:[file],excludedAttachmentIds:[],includedAttachmentIds:[],
    displayName:file.name,stepKind:'file',detailLevel:'full',
  }};
  return {node,entries,label:book.label,start:book.start,target:book.target};
}

export async function chapterSpec() {
  const executablePath = [process.env.CHROME_PATH, chromium.executablePath(),
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium'].find(p => p && existsSync(p));
  const browser = await chromium.launch({ headless: true, executablePath });
  try {
    const books = await Promise.all([algebra, essays].map(book => makeBook(browser, book)));
    const nodes = books.map(({ node }, i) => ({ ...node, position: { x: i * 2200, y: 0 } }));
    const scene = { nodes, edges: [], chapterDemo: books.map(({ node, ...meta }) => ({ ...meta, id: node.id })) };
    return { title: '章节标尺', canvasName: '非数字章节', lighting: 'light', scene, initial: 2, variants: modes,
      start: books[0].label, views: Object.fromEntries(books.map(b => [b.label, [b.node.id]])) };
  } finally {
    await browser.close();
  }
}
