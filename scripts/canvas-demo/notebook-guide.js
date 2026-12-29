// Loaded only for the explicit live notebook walkthrough. The app, editors,
// environment picker, history and polling all come from the product frame.
export function installNotebookGuide(win, nav) {
  const url = 'https://notebook.example.test/';
  const doc = win.document;
  const original = win.fetch.bind(win);
  const ready = win.demoReady;
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const reply = (data, status = 200) => win.Response.json(data, { status });
  const runs = new Map();
  const sessions = new Map();
  const oldId = 'c824f231';
  let connection, kernels, local, step, sequence = 0, version = 0;
  const labels = ['连接服务器', '选择已有会话', '断开后重连', '原会话已结束', '服务器休眠', '本机首次运行'];
  const tabs = ['connect', 'select', 'resume', 'missing', 'sleep', 'local'];
  const hint = document.createElement('div');
  hint.className = 'nb-hint';
  const say = text => { hint.textContent = text; };
  const reset = index => {
    step = index;
    connection = [2,3,4].includes(step) ? 'demo-' + ++sequence : '';
    kernels = [
      { id: oldId, path: '数据分析.ipynb', name: 'python3', state: 'idle' },
      { id: 'd937e422', path: '月度汇总.ipynb', name: 'python3', state: 'busy' },
    ].slice(index === 3 ? 1 : 0);
    sessions.clear();
    sessions.set(oldId, 20);
    sessions.set('d937e422', 8);
    local = undefined;
    for (const run of runs.values()) if (!run.finishedAt) {
      Object.assign(run, { status: 'cancelled', finishedAt: Date.now(), revision: run.revision + 1 });
    }
  };
  const listing = () => ({ baseUrl: url, connectionId: connection, kernels,
    kernelspecs: [{ name: 'python3', displayName: 'Python 3 · 数据分析环境', language: 'python' }] });
  const fail = (reason, status = 409) => reply({ error: '演示会话暂不可用', reason }, status);
  let asleep = false;
  function status(run) {
    if (!run || run.finishedAt) return run;
    const elapsed = Date.now() - run.createdAt;
    run.revision++;
    if (elapsed < run.cold) {
      run.notebookPhase = elapsed < 900 ? 'starting-server' : elapsed < 1750 ? 'starting-kernel' : 'connecting-kernel';
      return run;
    }
    delete run.notebookPhase;
    run.status = 'running';
    run.startedAt = run.createdAt + run.cold;
    if (elapsed < run.cold + 520) return run;
    const remote = run.environment.type === 'jupyter';
    const id = run.environment.kernelId;
    let count = remote ? sessions.get(id) : local;
    const source = run.source.trim();
    if (source === 'count = 20\ncount') {
      count = 20;
      if (remote) sessions.set(id, count); else local = count;
      run.output = '20';
      say('变量 count 已保存为 20。现在运行右边的单元格，检查能否直接使用它。');
    } else if (source === 'count * 2') {
      run.output = count == null ? 'NameError: name ‘count’ is not defined' : String(count * 2);
      if (count == null) say('这个会话还没有 count。切换到「数据分析.ipynb」继续原来的计算，或先运行定义 count 的单元格。');
      else say('结果是 ' + run.output + '。当前会话保留了 count = ' + count + '，再次运行会复用这份会话。');
    } else {
      run.output = '仅演示预设示例，不会执行输入的代码。';
    }
    run.status = /^\d+$/.test(run.output) ? 'success' : 'error';
    run.finishedAt = Date.now();
    run.exitCode = run.status === 'success' ? 0 : 1;
    return run;
  }
  win.fetch = async (input, init) => {
    const path = new URL(typeof input === 'string' ? input : input.url, win.location.href).pathname;
    if (path !== '/__thoughtdag_run') return original(input, init);
    if (!init?.body) return reply({ service: 'thoughtdag-local-runner', version: 1 });
    const body = JSON.parse(init.body);
    const connections = connection ? [{ id: connection, baseUrl: url }] : [];
    const epoch = version;
    if (['connect', 'kernels', 'kernelAttach', 'kernelStart'].includes(body.op)) await wait(340);
    if (version !== epoch) return fail('expired', 404);
    switch (body.op) {
      case 'environments':
      case 'connections': return reply({ connections, local: { available: true, version: 'Python 3.13.9' } });
      case 'runs': return reply({ runs: [...runs.values()].filter(item => item.canvasId === body.canvasId).map(status) });
      case 'status': return runs.has(body.runId) ? reply(status(runs.get(body.runId))) : fail('missing', 404);
      case 'connect':
        connection ||= 'demo-' + ++sequence;
        say('展开「选择要继续的会话」，选择「数据分析.ipynb」，再点「连接并使用」。这里保存了 count = 20。');
        return reply(listing());
      case 'kernels':
        if (asleep) {
          asleep = false;
          say('服务没有响应。演示中模拟管理员已把服务唤醒，请再次点「重连原会话」。');
          return fail('offline', 502);
        }
        if (body.connectionId !== connection) return fail('expired', 404);
        if (step === 3) say('原会话已经结束，系统没有自动切换。可以选择「月度汇总」或主动从空白开始。');
        kernels.forEach(kernel => { kernel.state = 'idle'; });
        return reply(listing());
      case 'kernelAttach': {
        const kernel = kernels.find(item => item.id === body.kernelId);
        if (!kernel) return fail('missing', 404);
        if (kernel.state !== 'idle') return fail('busy');
        say(sessions.has(kernel.id) ? '已接回会话，代码尚未执行。点节点右下角「运行」，查看原会话的变量。'
          : '这是新的空白会话，原会话里的 count 不会被复制。点击「运行」查看差异。');
        return reply({ kernel });
      }
      case 'kernelStart': {
        const kernel = { id: 'fresh-' + ++sequence, name: 'python3', state: 'idle' };
        kernels.push(kernel);
        return reply({ kernel });
      }
      case 'disconnect':
        connection = '';
        say('只断开了连接，原会话还在。再次点击「连接服务器」，核对上次使用的会话后再连接。');
        return reply({ disconnected: true });
      case 'kernelRestart':
        if (body.kernelId) sessions.delete(body.kernelId); else local = undefined;
        say('重启会清空变量。点击顶部场景可重新开始演示。');
        return reply({ kernel: {} });
      case 'start': {
        const remote = body.environment.type === 'jupyter';
        if (remote && !connection) return fail('expired', 404);
        const run = { ...body, runId: 'sample-' + ++sequence, status: 'queued', createdAt: Date.now(), revision: 0,
          output: '', exitCode: null, cold: !remote && local == null ? 2600 : 0 };
        runs.set(run.runId, run);
        return reply(status(run), 202);
      }
      case 'interrupt': {
        const run = runs.get(body.runId);
        if (!run) return fail('missing', 404);
        return reply(Object.assign(run, { status: 'cancelled', finishedAt: Date.now(), revision: run.revision + 1 }));
      }
      case 'diagnose': return reply({ diagnostics: [] });
      case 'complete': return reply({ items: [] });
      default: return fail('offline', 503);
    }
  };

  const buttons = [];
  const makeNode = (id, x, source, env) => ({
    id, type: 'thought', position: { x, y: -42000 }, width: 550, height: 480, dragHandle: '.drag-handle',
    data: { stepKind: 'notebook-cell', question: source, response: '', responses: [], responseIndex: -1,
      createdAt: new Date().toISOString(), isEditing: false, isEditingResponse: false, isLoading: false,
      isCollapsed: false, attachments: [], highlights: [], tokenCount: 8,
      excludedAttachmentIds: [], includedAttachmentIds: [], runnableEnvironment: env },
  });
  const select = async index => {
    const epoch = ++version;
    const live = () => epoch === version;
    for (let i = 0; i < 160 && !win.__rf; i++) await wait(30);
    if (!live()) return;
    const canvas = win.__store.getState();
    reset(index);
    asleep = index === 4;
    buttons.forEach((button, i) => button.setAttribute('aria-pressed', String(i === index)));
    history.replaceState(null, '', '#' + tabs[index]);
    const prefix = 'demo-notebook-' + epoch;
    const left = -42000;
    const pair = index === 5;
    const remote = connection ? { type: 'jupyter', connectionId: connection, baseUrl: url, kernelId: oldId, kernelName: 'python3' } : undefined;
    const nodes = pair ? [makeNode(prefix, left, 'count = 20\ncount'), makeNode(prefix + '-2', left + 585, 'count * 2')]
      : [makeNode(prefix, left, 'count * 2', remote)];
    win.__ui.getState().setCanvasDetail('full');
    canvas.setNodes([...canvas.nodes.filter(node => !node.id.startsWith('demo-notebook-')), ...nodes]);
    const focus = () => {
      const span = pair ? 1135 : 550;
      const zoom = Math.min(1.05, (win.innerWidth - 120) / span, (win.innerHeight - 120) / 480);
      void win.__rf.setViewport({ zoom, x: (win.innerWidth - span * zoom) / 2 - left * zoom,
        y: (win.innerHeight - 480 * zoom) / 2 + 42000 * zoom - 8 }, { duration: 0 });
    };
    if (win.__rf) focus(); else apiFocus([prefix], 0);
    say([
      '示例地址已填好，无需令牌。点「连接服务器」查看运行中的会话。',
      '选择「数据分析.ipynb」继续使用变量，或者点「从空白开始」对比新会话。',
      '点「重连原会话」直接接回原进程。也可以先点「断开服务器」，再按提示重新连接。',
      '点击「重连原会话」，看原会话消失后如何处理。不会自动新建或执行代码。',
      '点「重连原会话」，模拟服务器暂时无法访问。服务恢复后可再次重连。',
      '先点左侧「运行」，观察服务器和内核启动。再运行右侧单元格，验证同一会话共享变量。',
    ][index]);
    const get = selector => doc.querySelector('[data-id="' + prefix + '"] ' + selector);
    const until = async selector => {
      for (let i = 0; i < 150 && live(); i++) {
        const element = get(selector);
        if (element && !element.disabled) return element;
        await wait(40);
      }
    };
    await wait(160);
    if (!live()) return;
    if (win.__rf) focus(); else apiFocus([prefix], 0);
    if (pair) return;
    const environmentButton = await until('[data-runnable-environment]');
    if (!environmentButton || !live()) return;
    await wait(120);
    if (!live()) return;
    if (!get('[data-runnable-environment-panel]')) get('[data-runnable-environment]')?.click();
    await wait(200);
    if (!live()) return;
    if (!get('[data-runnable-environment-panel]')) get('[data-runnable-environment]')?.click();
    if (index > 1 || !live()) return;
    const mode = await until('[data-runnable-environment-panel] select');
    if (!mode || !live()) return;
    mode.value = 'jupyter';
    mode.dispatchEvent(new win.Event('change', { bubbles: true }));
    const input = await until('[data-runnable-jupyter-url]');
    if (!input || !live()) return;
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value').set.call(input, url);
    input.dispatchEvent(new win.Event('input', { bubbles: true }));
    if (index === 1) (await until('[data-runnable-connect]'))?.click();
  };
  let apiFocus;
  win.demoReady = (api, views) => {
    if (apiFocus) return;
    apiFocus = api.focus;
    ready(api, views);
    document.querySelector('header small').textContent = '模拟服务 · 请勿填写真实凭据';
    nav.replaceChildren();
    document.querySelectorAll('.nb-hint').forEach(element => element.remove());
    nav.after(hint);
    const style = document.createElement('style');
    style.textContent = '.nb-hint{padding:10px 20px;background:var(--tint);color:var(--ink);line-height:1.6;border-bottom:1px solid var(--line)}.canvas-only .nb-hint{display:none}nav{overflow:auto}';
    document.head.append(style);
    labels.forEach((label, i) => {
      const button = document.createElement('button');
      button.textContent = label;
      button.onclick = () => void select(i);
      nav.append(button);
      buttons.push(button);
    });
    const fromLink = () => void select(Math.max(0, tabs.indexOf(location.hash.slice(1))));
    window.addEventListener('hashchange', fromLink);
    win.requestAnimationFrame(fromLink);
  };
}
