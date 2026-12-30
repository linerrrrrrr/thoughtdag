// Run from the project root with node scripts/preview-side-discussion.mjs [port].
// The live demo host uses isolated stores and never mounts the product API.
import { installPreviewTransport } from '../src/lib/visual-transport.ts';
import { serve } from './canvas-demo/live.mjs';

// Executes inside the same iframe as the real App, before importing its stores.
function startExample(lang, { DEFAULT_NODE_WIDTH, LAYOUT_H_GAP }) {
  const zh = lang === 'zh';
  const label = (cn, en) => zh ? cn : en;
  const quote = '国内买断价、学生优惠和海外定价';
  const examples = [
    ['国内可以定多少？', '可以先考虑 99 元买断。'],
    ['国内改成 79 元买断，学生半价，就这样定。', '国内买断价为 79 元，学生可享半价。'],
    ['学生优惠仅限国内。海外呢？', '学生优惠只面向国内学生。海外买断价建议定为 12 美元。'],
    ['海外先别定，12 美元留作候选。', '海外价格待定，12 美元仅作备选。'],
    ['美元符号怎么输入？', '在美式键盘上按 Shift + 4，即可输入 $。'],
  ];
  const node = (id, question, response, x, height) => ({
    id, type: 'thought', dragHandle: '.drag-handle', position: { x, y: 0 }, width: DEFAULT_NODE_WIDTH, height,
    data: {
      question, response, responses: [response], responseIndex: 0, generatedBy: ['demo'], model: 'demo',
      detailLevel: 'full', isCollapsed: false, isEditing: false, isEditingResponse: false, isLoading: false,
      highlights: [], highlightMode: 'tag', attachments: [], excludedAttachmentIds: [], includedAttachmentIds: [],
      tokenCount: 0, layoutDirection: 'vertical',
    },
  });
  const home = node('home', '「拾页」发布页应该写哪些内容？', [
    '### 一句话介绍',
    '拾页是一款给读者用的摘录工具。读完一本书，能按主题找回读过的段落，也能一键跳回原文。',
    '### 使用示例',
    '用一组连续截图演示从选中文字、添加标签到导出读书笔记的过程。',
    '### 购买方式',
    '分别写清' + quote + '。尚未确定的价格先不公开。',
  ].join('\n\n'), 0, 640);
  const prior = node('prior', '首屏怎么介绍拾页？', '用「随手摘录，随时回到原文」作为主标题，配一张从摘录跳回书中段落的截图。',
    home.position.x + home.width + LAYOUT_H_GAP, 320);
  const edge = { id: 'prior-link', source: home.id, target: prior.id, sourceHandle: 'out-right', targetHandle: 'in-left',
    type: 'smoothstep', data: {}, style: { stroke: '#6B5CE7', strokeWidth: 2 },
    markerEnd: { type: 'arrowclosed', color: '#6B5CE7', width: 18, height: 18 } };
  // Seed the full graph before bootProjects. Importing the stores again after
  // a live Vite update could write the fixture into a different store instance.
  const now = new Date().toISOString();
  home.data.highlights.push({ id: 'price', text: quote, at: now });
  const nodes = [home, prior], edges = [edge];
  examples.forEach(([question, answer], i) => {
    const turn = node('turn-' + (i + 1), question, answer, 0);
    turn.hidden = true;
    Object.assign(turn.data, { sideChatMember: true, askedAt: now, executionKind: 'api' });
    nodes.push(turn);
    edges.push({
      ...edge, id: 'side-' + turn.id, hidden: true, source: i ? 'turn-' + i : home.id, target: turn.id,
      sourceHandle: i ? 'continue' : 'ruler/text//price/0', targetHandle: 'top',
      data: i ? { sideDock: 'turn' } : {
        sideDock: 'root', highlightPrompt: { before: '', after: '' },
        sideOrigin: { ownerId: home.id, question: home.data.question, quote },
      },
    });
  });
  localStorage.setItem('thoughtdag.explicitContextOnly', 'on');

  // Return only references that were actually sent to the model. Keep these
  // example replies separate from the product's prompt and validation code.
  function distill({ task, turns, current }) {
    const selected = turns.find(turn => turn.id === task.focusTurnId);
    const focus = task.focus || '';
    const draft = (question, answer, sources, reviewNotes = []) => JSON.stringify({
      status: 'draft', question, answer, sourceIds: sources.map(turn => turn.id), reviewNotes, topics: [],
    });
    const match = index => turns.find(turn => turn.question === examples[index][0]);
    if (task.reviseCurrent && current && match(1) && match(2) && match(3)) {
      const answer = current.answer.replace('分别写清' + quote + '。尚未确定的价格先不公开。',
        '国内买断价为 79 元，半价优惠仅适用于国内学生。海外价格尚未确定，12 美元仅为候选，暂不对外公布。');
      return draft(current.question, answer, [match(1), match(2), match(3)]);
    }
    if ((/符号|键盘|输入|shift|symbol|keyboard/i.test(focus) || (!focus && selected === match(4))) && match(4)) {
      return draft('如何在美式键盘上输入美元符号？', match(4).answer, [match(4)]);
    }
    if (match(1) && match(2) && match(3)) {
      const homeOnly = /国内|学生|student/i.test(focus);
      const abroad = /海外|美元|overseas/i.test(focus);
      if ((abroad && !homeOnly) || (!focus && [match(2), match(3)].includes(selected))) {
        return draft('「拾页」的海外买断价格确定了吗？', '海外价格尚未确定，12 美元仅为候选。学生优惠只适用于国内。', [match(2), match(3)]);
      }
      if ((homeOnly && !abroad) || (!focus && selected && [match(0), match(1)].includes(selected))) {
        return draft('「拾页」国内买断价是多少？学生优惠适用于谁？', '买断价为 79 元，半价优惠仅适用于国内学生。', [match(1), match(2)]);
      }
      return draft('「拾页」国内和海外的买断价分别是多少？哪些学生能享受优惠？',
        '国内买断价为 79 元，半价优惠仅适用于国内学生。\n\n海外价格尚未确定，12 美元仅为候选。',
        [match(1), match(2), match(3)], ['已采用改价后的金额，略去与定价无关的键盘操作。']);
    }
    const turn = selected ?? turns[0];
    return draft(turn.question, turn.answer, [turn], [label('本地模拟仅复述选中轮次或首轮。', 'This local demo echoes the selected or first turn.')]);
  }

  const isolatedFetch = window.fetch;
  window.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (url.pathname !== '/api/stream') return isolatedFetch(input, init);
    const { messages } = JSON.parse(init.body);
    const content = messages.findLast(message => message.role === 'user')?.content;
    let payload;
    try { payload = JSON.parse(content); } catch { /* Ordinary follow-up. */ }
    const priorAnswer = messages.findLast(message => message.role === 'assistant')?.content;
    const text = payload?.task?.kind === 'side_chat_distill' ? distill(payload)
      : priorAnswer ? label('本机模拟收到的上一条回答', 'Previous answer received by this demo') + '\n\n' + priorAnswer
        : label('本机模拟未收到上游回答。', 'This demo received no previous answer.');
    await new Promise(resolve => setTimeout(resolve, 500));
    init.signal?.throwIfAborted();
    return new Response('data: ' + JSON.stringify({ text }) + '\n\ndata: [DONE]\n\n',
      { headers: { 'Content-Type': 'text/event-stream' } });
  };

  window.demoError = error => {
    console.error(error);
    parent.document.getElementById('status').textContent = label('示例加载失败，请刷新重试。', 'Unable to load the example. Please reload.');
  };
  window.demoReady = api => {
    api.focus([home.id], 0);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const action = document.querySelector('[data-flow-actions="home"] [data-flow-resume]');
      if (!action) return window.demoError(new Error('Missing side chat action.'));
      // Frame the measured dock with its owner once. Leave the toolbar and
      // rail clear, and keep the chat readable in very narrow windows.
      requestAnimationFrame(() => {
        const dock = document.querySelector('[data-side-owner="home"]');
        const canvas = dock?.closest('.react-flow');
        const flow = window.__rf;
        if (flow && canvas) {
          const view = flow.getViewport();
          const span = home.width - dock.offsetLeft;
          const zoom = Math.min(view.zoom, Math.max(.65, (canvas.clientWidth - 108) / span));
          const left = Math.max(88, (canvas.clientWidth - span * zoom) / 2);
          void flow.setViewport({ x: left - dock.offsetLeft * zoom, y: view.y, zoom });
        }
        parent.ready(api.light);
      });
      action.click();
    }));
  };
  return { files: {}, scene: { nodes, edges }, canvasName: '拾页' };
}

function shell() {
  return `<!doctype html><html lang="zh-CN"><head>
    <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>拾页 · 侧聊演示</title><link rel="icon" href="data:,">
    <style>
      body{margin:0;height:100dvh;display:flex;flex-direction:column;font:14px/1.5 system-ui,sans-serif;
        background:#fff;color:#202632;--line:#dce0e8;--hover:#f1f3f6}
      body.dark{background:#202630;color:#e9edf4;--line:#3b4654;--hover:#323d4b}
      header{display:flex;align-items:center;gap:8px;padding:8px 16px;border-bottom:1px solid var(--line)}
      span{flex:1}button{color:inherit;background:none;border:1px solid var(--line);border-radius:6px;
        padding:5px 12px;font:inherit;cursor:pointer}
      button:hover{background:var(--hover)}iframe{border:0;flex:1;min-height:0}
    </style></head>
    <body>
      <header><span id="status"></span><button id="theme" disabled></button><button id="reset"></button></header>
      <iframe title="画布"></iframe>
      <script type="text/plain" id="fixture">
        ${installPreviewTransport}
        ${startExample}
      </script>
      <script>
        const en = location.hash === '#en';
        const label = (cn, eng) => en ? eng : cn;
        const info = document.querySelector('#status'), theme = document.querySelector('#theme');
        const reset = document.querySelector('#reset'), frame = document.querySelector('iframe');
        document.documentElement.lang = en ? 'en' : 'zh-CN';
        document.title = label('拾页 · 侧聊演示', 'Side chat demo');
        frame.title = label('示例画布', 'Example canvas');
        info.textContent = label('正在加载本地模拟…', 'Loading local demo…');
        theme.textContent = label('深色', 'Dark');
        reset.textContent = label('重置示例', 'Reset example');
        reset.onclick = () => location.reload();
        window.ready = light => {
          info.textContent = label('侧聊演示 · 本机模拟 AI 回复，刷新后重置。', 'Side chat demo · Replies are simulated locally. Reloading resets the example.');
          theme.disabled = false;
          theme.onclick = () => {
            const dark = document.body.classList.toggle('dark');
            light(dark ? 'dark' : 'light');
            theme.textContent = dark ? label('浅色', 'Light') : label('深色', 'Dark');
          };
        };
        window.mountCanvas = host => {
          const script = host.document.createElement('script');
          script.textContent = document.getElementById('fixture').textContent +
            'const lang = ' + JSON.stringify(en ? 'en' : 'zh') + ';installPreviewTransport({}, lang);' +
            'window.demoInput = import("/src/lib/constants.ts").then(layout => startExample(lang, layout));';
          host.document.body.append(script);
        };
        frame.src = '/canvas.html';
      </script>
    </body></html>`;
}

process.env.THOUGHTDAG_DEMO_PORT = process.argv[2] ?? process.env.THOUGHTDAG_DEMO_PORT ?? '6189';
await serve(shell, []);
