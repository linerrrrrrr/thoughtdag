# 磁吸排序

画布库侧边栏、画布库卡片网格、To-Do List 的分组和待办都使用 [useMagneticSort](../../src/lib/magnetic-sort/use-magnetic-sort.ts)。列表和网格共用拖动手势、预览、动画、边缘滚动与取消。调用方负责显示行内容和保存结果。

## 接入一个列表

每个排序区域使用一个稳定的根元素和一组有序 ID。行 ID 在这个区域内唯一。根元素接收指针事件，外层占位元素提供测量位置，内层内容负责让位动画。将拖动手势绑定到标题等明确的操作对象，其他按钮保留原来的行为。

```tsx
const root = useRef<HTMLDivElement>(null);
const groups = [{ id: 'rows', ids: rows.map(row => row.id) }];
const sort = useMagneticSort({
  rootRef: root, groups, disabled: readOnly,
  onPlace: move => {
    const index = placementIndex(groups[0].ids, move);
    if (index >= 0) moveRow(move.itemId, index);
  },
});
const shown = sort.previewGroups ?? groups;

return <div ref={root} {...sort.pointerHandlers} data-cursor={sort.active ? 'dragging' : 'neutral'}>
  <div ref={el => sort.registerList('rows', el)}>
    {shown[0].ids.map(id => <div key={id} ref={el => sort.registerSlot(id, el)}
      data-magnetic-placeholder={sort.hiddenId === id || undefined}>
      <div ref={el => sort.registerCard(id, el)}>
        <button type="button" {...sort.handleProps(id)} onClick={() => openRow(id)}>
          {rowById.get(id)?.title}
        </button>
      </div>
    </div>)}
  </div>
</div>;
```

`placementIndex` 位于 [geometry.ts](../../src/lib/magnetic-sort/geometry.ts)。它在移除拖动行后的目标序列中计算插入位置。找不到相邻行时返回 `-1`。也可以把 `itemId`、`groupId`、`targetId`、`placement` 直接交给现有的排序命令。异步保存需要返回对应的 Promise，并通过 `onError` 告知用户失败原因。

## 分组、缩放与取消

- 跨组移动时为每一组注册列表，按预览中的 ID 从同一个索引查找行。空组也需要可命中的区域。用 `receiverAt` 指定组标题作为接收位置，松手时追加至组末尾。`hoverGroupId` 用于显示目标组，`revealedGroupId` 用于悬停后临时展开。
- 拖动分组和拖动组内条目各用一个区域。它们可以通过 `scrollRef` 共用滚动容器。只允许当前手势的区域让位。长内容可以用 `previewSource` 指定跟随指针的标题。见 [待办清单](../../src/lib/use-todo-reorder.ts)。
- 画布坐标和界面缩放由排序组件换算。预览使用不接收事件的副本。网格传入 `layout: 'grid'`。画布库对文件夹、搜索范围、卡片外观和持久化命令的转换见[画布库适配](../../src/lib/use-canvas-library-drag.ts)。
- 移动不足 5 个屏幕像素时保留点击。拖动期间只用 `previewGroups` 渲染，松手后通过 `onPlace` 记录一次操作。取消、失去窗口焦点或离开有效区域松手时丢弃预览。列表 ID 或顺序变化时取消旧手势。同一批 ID 的业务范围切换时应更新 `scopeKey`。
- 提供适合该功能的键盘移动方式。待办清单的标题支持 Alt 加上下方向键。文字编辑、复选框和行尾菜单应独立于拖动。

## 验收

运行 `npm run test:library-geometry`、`npm run test:library-magnetic-ui` 和 `npm run test:todo-ui`。最后一项通过 `APP_URL` 连接本机开发服务器。确认拖动时仅相邻行让位、原数据未写入，取消恢复原位，松手只需一次撤销。核对同组、跨组、空组、折叠组、画布缩放、边缘滚动和减少动态效果设置。
