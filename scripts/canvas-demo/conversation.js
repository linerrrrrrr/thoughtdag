import { getViewportForBounds } from '@xyflow/react';
import { showSide } from '../../src/components/side-chat/side-chat-view';
import { buildQuestionDraft } from '../../src/lib/question-draft';
import { createSide } from '../../src/lib/side-chat';
import { useStore } from '../../src/store';

const route = [
  '沿东岸从北门走到芦苇湾，回程再过木桥。两小时里留一半时间停下来，第一次观鸟也能跟得上。',
  '| 时间 | 位置 | 先看哪里 |\n| --- | --- | --- |\n| 07:00 | 北门木桥 | 岸边的浅水 |\n| 07:25 | 芦苇湾 | 芦苇与水面交界处 |\n| 08:00 | 观鸟屋 | 湖心岛的背风面 |\n| 08:35 | 回程林道 | 伸向步道的树枝 |',
  '### 木桥上先用眼睛找',
  '先把望远镜挂在胸前，用眼睛找一只不太动的鸟。说清它在第几个桥墩旁，等大家都找到，再一起举起望远镜。',
  '### 在芦苇湾听五分钟',
  '到了木栈道的第一个转角，找一处不挡路的地方站定。留意芦苇间忽然晃动的一小片叶尖，或是水边一圈慢慢扩大的波纹。',
  '### 到观鸟屋记第一条记录',
  '挑一扇能看清浅滩的窗，把鸟的大小、嘴的形状和动作分别记下来。记不住名字也没关系，画个轮廓，回去对着图鉴查。',
  '### 回程沿林道慢慢走',
  '听到短促的叫声时，先看看树枝末端。小鸟常成群经过，等最先出现的那只飞走，后面几只还会沿着同一排树移动。',
].join('\n\n');

const equipment = [
  '包里只放水、薄外套和记录本。望远镜挂在胸前，铅笔别在本子上，这样停下来时不用翻包。',
  '### 出发前',
  '把镜头盖收进固定的口袋。用远处的路牌练习对焦，直到两眼看到的画面清楚地合在一起。',
  '### 在桥上',
  '先用肉眼找好参照物，再把望远镜举到眼前。双肘靠近身体，画面会稳一些。',
  '### 在观鸟屋',
  '记录本每一行只写一种鸟。把位置、数量和行为分开，飞过的单独记，以免和水面停留的重复。',
  '### 下雨时',
  '把记录本放进密封袋。擦干机身后再收进包里，回家及时取出晾干。',
].join('\n\n');

function answered(node, question, response) {
  return { ...node, selected: false, data: {
    ...node.data, question, response, responses: [response], responseIndex: 0,
    isEditing: false, questionEditor: undefined, detailLevel: 'full',
  } };
}

// Use the same creation and placement rules as a new canvas. Only the text
// is staged. No saved layout or custom side width participates in this case.
export function conversationGraph() {
  const root = buildQuestionDraft({ nodes: [] }, {}, 'walk');
  const first = answered(root.node, '周六早上想带两位朋友去东岸观鸟。第一次去，两小时怎么安排？', route);
  const next = buildQuestionDraft({ nodes: [first] }, { parentId: first.id, extensionSide: 'bottom' }, 'journal');
  const second = answered(next.node, '如果临时下起小雨，哪些停留点适合记观察笔记？', equipment + '\n\n' + route);
  return { nodes: [first, second], edges: [next.edge], views: { '起点与侧聊': [first.id], '后续问答': [second.id] } };
}

// Preview pointer proximity without scaling or moving the actual click targets.
function previewRailMotion() {
  // Let the canvas handle Escape on the first hover, even after choosing a variant.
  document.addEventListener('pointerover', event => {
    if (!event.target.closest?.('[data-rail-chat]') || document.hasFocus() || window.parent === window) return;
    const shell = window.parent.document;
    if (shell.hasFocus() && shell.activeElement?.matches('body, button:not(:focus-visible)')) window.focus();
  });
  let previous;
  function clear() {
    previous?.style.removeProperty('--demo-proximity');
    previous = undefined;
  }
  function track(event) {
    const button = event.target.closest?.('.side-chat-row, .side-chat-switches button:not([data-rail-stack])');
    if (!button || event.pointerType === 'touch') return clear();
    const rail = button.closest('.side-chat-rail');
    if (rail !== previous) clear();
    previous = rail;
    const box = (button.closest('.side-chat-row') ?? button).getBoundingClientRect();
    const distance = Math.abs((event.clientY - box.top) / box.height - .5);
    const weight = (1 + Math.cos(Math.PI * Math.min(1, distance / 1.5))) / 2;
    rail?.style.setProperty('--demo-proximity', weight.toFixed(3));
  }
  return () => {
    clear();
    const enabled = getComputedStyle(document.body).getPropertyValue('--demo-rail-motion').trim() === '1';
    if (enabled) {
      // Scrolling under a stationary mouse crosses buttons without a pointermove.
      document.addEventListener('pointerover', track, true);
      document.addEventListener('pointermove', track, true);
      document.addEventListener('pointerleave', clear);
    } else {
      document.removeEventListener('pointerover', track, true);
      document.removeEventListener('pointermove', track, true);
      document.removeEventListener('pointerleave', clear);
    }
  };
}

// Run only after the isolated preview has booted, never on a restored scene.
export function openConversationSide() {
  const examples = window.demoInput.sideChats;
  const id = createSide('walk');
  if (!id) throw new Error('无法创建样例侧聊。');
  const samples = new Map([[id, ['只背一个小包，需要带哪些东西？', equipment]]]);
  const first = new Map([['walk', id]]);
  for (const [owner, questions] of Object.entries(examples ?? {})) {
    for (const [question, answer] of questions) {
      const chat = createSide(owner);
      if (!chat) continue;
      samples.set(chat, [question, answer]);
      if (!first.has(owner)) first.set(owner, chat);
    }
  }
  const state = useStore.getState();
  state.setNodes(state.nodes.map(node => samples.has(node.id) ? answered(node, ...samples.get(node.id)) : node));
  showSide('walk', id);
  return (focus, flow) => ({
    start: '起点与侧聊',
    variant: examples ? previewRailMotion() : undefined,
    focus(ids, duration = 280) {
      const owner = ids?.[0] ?? 'walk';
      if (!first.has(owner)) return focus(ids, duration);
      showSide(owner, first.get(owner));
      requestAnimationFrame(() => {
        const dock = document.querySelector('[data-id="' + owner + '"] .side-chat-window');
        if (!dock) return focus(ids, duration);
        const box = flow.getNodesBounds(ids ?? ['walk', 'journal']);
        const side = dock.getBoundingClientRect();
        const { x } = flow.screenToFlowPosition({ x: side.left, y: side.top });
        const bounds = { ...box, x, width: box.x + box.width - x };
        // Keep the switch column clear of the creation palette at actual size.
        if (examples && ids?.length === 1) {
          const palette = document.querySelector('[data-content-palette]')?.getBoundingClientRect();
          const left = Math.max(120, (palette?.right ?? 0) + 70, (innerWidth - bounds.width) / 2);
          const top = Math.max(62, (innerHeight - bounds.height) / 2);
          void flow.setViewport({ x: left - bounds.x, y: top - bounds.y, zoom: 1 }, { duration });
          return;
        }
        void flow.setViewport(getViewportForBounds(bounds, innerWidth, innerHeight, 0.04, 1, 0.12), { duration });
      });
    },
  });
}
