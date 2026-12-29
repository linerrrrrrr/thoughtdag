import { existsSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const content = {
  pdf:'<div class="kicker">滨水生态观察　 /　 春季样线 01</div><h1>芦苇湾的清晨</h1><p>同一时段，沿湖记录三处样点的水鸟数量。芦苇湾浅滩停留的白鹭最多，木桥下的水面更安静。</p><h3>各样点观察数量　<span>只</span></h3>'+[['芦苇湾',28],['东岸木桥',19],['北门水塘',12]].map(([n,i],j)=>'<div class="bar">'+n+'<b style="width:'+i*10+'px;background:'+['#267773','#60a39a','#abd0c8'][j]+'"></b>'+i+'</div>').join(''),
  docx:'<h1 class="report">湖岸步道调研纪要</h1><p class="small">实地记录　·　东岸段　·　4 月 16 日</p><h2>一、观察范围</h2><p>从北门沿水边步行至木桥，在步道入口、观鸟台和芦苇湾各停留二十分钟，记录往来的行人和骑行者。</p><h2>二、主要发现</h2><p>观鸟台附近的长椅最受欢迎。清晨，人们更愿意坐在面朝水面的那一侧。</p>',
  xlsx:'<h2 style="color:#255953;margin-top:0">东岸观测记录　 /　 春季</h2><table><tr><th>观测点</th><th>时间</th><th>白鹭</th><th>野鸭</th><th>合计</th></tr>'+[['北门水塘','06:30',4,8],['东岸木桥','07:10',7,12],['芦苇湾','07:50',16,12],['合计','',27,32]].map(([n,t,a,b])=>'<tr><td>'+n+'</td><td>'+t+'</td><td>'+a+'</td><td>'+b+'</td><td>'+(a+b)+'</td></tr>').join('')+'</table>',
  pptx:'<section><div>城市漫游　　/　　春季路线</div><h1>从木桥到芦苇湾</h1><p>沿着东岸，寻找清晨的水鸟</p><svg width="680" height="160" viewBox="0 0 680 160"><circle cx="530" cy="62" r="49" fill="#f1b861"/><path d="M0 40 Q105 110 273 56 T680 80V160H0Z" fill="#8ab6a8"/><path d="M0 76 Q110 22 384 90 T680 43V160H0Z" fill="#417f78"/><path d="M0 100 Q160 157 362 103 T680 122V160H0Z" fill="#215b5d"/></svg></section>',
};
const baseCSS = `
@page{margin:0}*{box-sizing:border-box}
html,body{margin:0;color:#253240;font-family:"Microsoft YaHei",sans-serif;font-size:21px}
main{padding:40px 46px}
.kicker,.small{font-size:16px;font-weight:600;letter-spacing:1px;color:#286f70;border-bottom:2px solid #83b5ae;padding-bottom:12px}
h1{font-size:37px;margin:22px 0 14px;letter-spacing:1px}
p{line-height:1.65;margin:0 0 12px}
.report{margin:0 0 16px;color:#1a395c}
h2{font-size:23px;color:#295985;margin:20px 0 10px}
h3{font-size:19px}
span{font-weight:normal;color:#77879e}
.bar{display:grid;grid-template-columns:90px auto 1fr;align-items:center;height:36px;font-size:18px}
.bar b{display:block;height:16px;margin:0 15px 0 auto;border-radius:3px}
.bar b{margin-left:0}
table{border-collapse:collapse;width:100%;margin-top:18px}
th{background:#266f69;color:white}
td,th{padding:13px 12px;border:1px solid #c8d9d8;text-align:center;font-size:19px}
td:first-child,th:first-child{text-align:left}
tr:nth-child(odd){background:#eef6f4}
tr:last-child{background:#d5eae5;font-weight:bold}
section{width:680px;height:382px;padding:48px;background:#e6f0ea;color:#204f52;position:relative}
section div{font-size:16px;letter-spacing:1px}
section h1{font-size:49px;margin:37px 0 8px}
section svg{position:absolute;bottom:0;left:0}
`;

const appendix = '<main style="break-before:page"><div class="kicker">滨水生态观察　 /　 春季样线 02</div>' +
  '<h1>木桥下的野鸭</h1><p>七点十分，桥下有十二只野鸭。桥面传来脚步声时，靠岸的几只向水面中央游去。</p>' +
  '<h2>下次观察</h2><p>沿用同一条样线，分别在工作日与周末的清晨记录鸟群数量。补记水位、风向和经过的人数。</p></main>';

// Create genuine PDF pages once for the PDF reader and the Office preview transport.
async function makePages() {
  const executablePath = process.env.CHROME_PATH ?? [chromium.executablePath(),
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium'].find(existsSync);
  const browser = await chromium.launch({ headless: true, executablePath });
  try {
    const doc = await browser.newPage();
    for (const [id, source] of Object.entries(content)) {
      const page = id === 'pptx' ? source : '<main>' + source + '</main>';
      await doc.setContent('<!doctype html><meta charset="utf-8"><style>' + baseCSS + '</style>' +
        page + (id === 'pdf' ? appendix : ''));
      const bytes = await doc.pdf({ width: '680px', printBackground: true,
        height: id === 'pptx' ? '382px' : id === 'xlsx' ? '480px' : '925px' });
      writeFileSync('src/assets/canvas-example/' + id + '.pdf', bytes);
    }
  } finally {
    await browser.close();
  }
}

await makePages();
