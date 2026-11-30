# 弹出物自然位置登记表

「自然位置」指用户打开一个界面时，应该看向哪里。登记时先找到参照物，再写展开方向、边缘空间不足时的处理，以及同时打开的其他界面。这里的「浮层」指盖在现有内容上的一层界面，来源菜单、指针旁的右键菜单和窗口中央的对话框都可能用这种方式呈现。

比如，首页的「Agent · Codex」是选择器的按钮，上方的「选择 Agent 来源」是这个选择器打开的菜单。「Codex」是菜单内的一行。点击这一行会切到模型设置，点击输入区的模型名也能直接打开同一设置。

| 从哪里打开 | 应该看向哪里 | 当前表现 |
| --- | --- | --- |
| 点输入区的「Agent · Codex」 | 来源按钮旁 | 来源列表对齐该按钮左边，上下方向随可用空间决定 |
| 从来源列表点「Codex」，或直接点模型名 | 本输入区的模型名按钮 | 双栏设置对齐按钮中心，单栏列表对齐按钮右边 |
| 在画布上右键连线 | 本次右键处 | 菜单左上角直接落在指针位置。靠边时可先平移画布，再右键打开 |

## 查位置

登记按具有独立位置的界面计数。单个界面的多个入口合并在一起。例如画布库的四种操作共用一项，选区属性和它上方可以独立留在原处的类型条各占一项。下方的当前位置依据来自源码。带有「现状与建议」的条目同时保留两者。

<script setup>
import { computed, ref } from 'vue'
import registry from '../../src/design-system/overlay-placement.json'

const query = ref('')
const terms = computed(() => query.value.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean))
const total = registry.groups.reduce((sum, group) => sum + group.surfaces.length, 0)
const matches = computed(() => registry.groups.map(group => {
  const surfaces = group.surfaces.filter(item => {
    const searchable = [
      group.title, group.frame, item.id, item.name, item.entry, item.natural,
      item.fallback ?? group.fallback, item.coexistence ?? group.coexistence,
      item.difference ?? '', ...item.evidence, ...group.evidence
    ].join(' ').toLocaleLowerCase()
    return terms.value.every(term => searchable.includes(term))
  })
  return { ...group, surfaces }
}).filter(group => group.surfaces.length))
const matchCount = computed(() => matches.value.reduce((sum, group) => sum + group.surfaces.length, 0))
</script>

<div class="placement-register">
  <label for="placement-query">按名称、入口、参照物或源文件查找</label>
  <input id="placement-query" v-model="query" type="search" placeholder="例如 Codex、右键、阅读器" />
  <p role="status">显示 {{ matchCount }} / {{ total }} 项</p>
  <section v-for="group in matches" :key="group.id">
    <h3 :id="group.id">{{ group.title }}（{{ group.surfaces.length }}）</h3>
    <p>{{ group.frame }}</p>
    <p v-if="group.evidence.length" class="placement-sources">本组共用实现 <code v-for="source in group.evidence" :key="source">{{ source }}</code></p>
    <details v-for="item in group.surfaces" :key="item.id" :id="item.id">
      <summary><strong>{{ item.name }}</strong> · {{ item.natural }}</summary>
      <dl>
        <dt>入口或发生条件</dt><dd>{{ item.entry }}</dd>
        <dt>空间不足时</dt><dd>{{ item.fallback ?? group.fallback }}</dd>
        <dt>与其他界面的关系</dt><dd>{{ item.coexistence ?? group.coexistence }}</dd>
        <template v-if="item.difference"><dt>现状与建议</dt><dd>{{ item.difference }}</dd></template>
        <dt>源码位置</dt>
        <dd><code v-for="source in item.evidence" :key="source">{{ source }}</code></dd>
      </dl>
    </details>
  </section>
</div>

## 相邻界面与盘点边界

<ul>
  <li v-for="row in registry.related" :key="row.name"><strong>{{ row.name }}</strong>。{{ row.position }}</li>
</ul>

主界面、嵌入桌面宿主的画布和离线 HTML 分别核对。系统文件选择器、原生下拉框和系统通知按宿主能力登记，同类触发按钮共用一项。工具提示的具体触发控件见[短提示审计](./tooltip-audit.md)。启动页、授权完成页、设计样张和官网是独立页面。源码中有定义但没有主界面入口的组件列在上面的边界说明里。

## 维护与复核

节点上的来源与模型菜单借用画布图层，打开时可以越过节点边缘。移动或缩放画布时，菜单跟着节点输入区的按钮，采用与该输入区相同的正文缩放。首页和右侧详情的同一选择器采用各自的界面密度。复核时分别从来源列表和模型名进入模型设置，检查两条路径对齐同一模型名按钮。两条路径按 Esc 分别返回来源列表和关闭面板。

位置数据集中在 `src/design-system/overlay-placement.json`，本页从它生成清单。每项的 `id` 用于检索，`evidence` 为「仓库相对路径#源码中可搜索的文字」。同组共用的空间回退与共存关系写在组上，单项有不同做法时采用该项的值。文中的界面单位遵循应用的界面缩放，现场截图测出的屏幕像素还受显示比例影响。

复核一个位置时，用同一个输入区或对象从各入口打开，检查菜单贴着谁。再移动画布、改变窗口尺寸，或打开表中注明可共存的界面，观察是否仍能完成原来的操作。能通过平移重新打开的边缘情况，记录这一操作成本。登记的共存关系来自组件互斥、停靠或叠放逻辑，尚未逐对做跨尺寸实机验收。

<style scoped>
.placement-register label, .placement-register dt { display: block; font-weight: 600; }
.placement-register input { width: min(100%, 32rem); margin-top: .4rem; padding: .4rem .65rem; border: 1px solid var(--vp-c-border); border-radius: 5px; color: var(--vp-c-text-1); background: var(--vp-c-bg); }
.placement-register details { padding: .5rem 0; border-bottom: 1px solid var(--vp-c-divider); }
.placement-register summary { cursor: pointer; }
.placement-register dl { margin: .5rem 0 0 1.2rem; }
.placement-register dt { margin-top: .45rem; }
.placement-register dd { margin: 0; }
.placement-register dd code, .placement-register .placement-sources code { display: block; width: fit-content; max-width: 100%; overflow-wrap: anywhere; white-space: normal; }
</style>
