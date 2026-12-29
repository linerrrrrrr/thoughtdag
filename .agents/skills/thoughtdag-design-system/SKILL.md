---
name: thoughtdag-design-system
description: Apply ThoughtDAG's established design language when adding, refining, or reviewing its application UI, including tool cards, reading panels, canvas nodes, and settings. Use for typography, spacing, shapes, colors, states, and responsive or zoom behavior; exclude backend-only work and unrelated websites.
---

# ThoughtDAG design system

Preserve the user's requested scope and the established application identity. This skill selects and verifies project rules; it does not authorize a redesign or changes to graph behavior.

## Find the relevant rule

Paths below are relative to this skill's installed location at `.agents/skills/thoughtdag-design-system/`.

- Read the relevant sections of [DESIGN.md](../../../DESIGN.md) and inspect the affected component. The **Overview** defines authority and surface profiles; **Typography**, **Layout**, **Shapes**, and **Components** define the visual rules.
- For inputs, menus, dialogs, or panels, use the [interaction contract](../../../docs/reference/interaction-contract.md) for dismissal and drafts. Match [modal scrims](../../../DESIGN.md#elevation--depth) to the blocked area.
- Measure [visible gaps](../../../docs/reference/visual-spacing.md#有框与无框) by axis, state and scale in product UI and HTML previews. Classify each edge independently. Use the outline or fill where visible and the nearest ink otherwise. Check hit areas separately. When changing measurement or trimming text, capture the accepted painted gaps first and preserve them with independent browser assertions. Check both [title and count](../../../docs/reference/visual-spacing.md#标题在色块内的居中) against the fill. Reuse `npm run spacing:check` and extend affected UI tests as needed.
- For toolbar entries, cards, or selection controls, read [Toolbar and card visibility](../../../DESIGN.md#toolbar-and-card-visibility) and use its four entry roles before choosing visibility or emphasis. Verify the affected [transition sequences](../../../docs/reference/design-acceptance.md#toolbar-card-visibility), including replacement and responsive overflow.
- For icon commands, clipped labels, or hover previews, apply [Hover and focus hints](../../../DESIGN.md#hover-and-focus-hints). Check the same action with a visible label, an icon alone, and keyboard focus using the [acceptance cases](../../../docs/reference/design-acceptance.md#hover-and-focus-hints).
- Choose checks from [design-acceptance.md](../../../docs/reference/design-acceptance.md). The development specimen at `/design-system.html` uses application styles; inspect the actual affected application surface as well.
- For crowded controls, clipped dialogs or blocked clicks, use the [layout visibility checks](../../../docs/reference/design-acceptance.md#layout-visibility) on the affected surfaces. Include the narrowest failing state in the browser regression.

Use these references when the corresponding task comes up:

- For interactive canvas previews or variant comparisons, use [thoughtdag-canvas-demo](../thoughtdag-canvas-demo/SKILL.md) with the product App.
- For a screen-level visual polish or hierarchy review, use the audit in [unslop](../unslop/SKILL.md). For incremental work, take the direction from the existing screen and apply the passes relevant to the requested change. Compare the same content and viewport before and after. The upstream skill is by [Damir Sokolovsky](https://github.com/heydamir/unslop/tree/620163eedb3529d9cd23a3994ed8d287d06f760d/skills/unslop).
- For web citations in an answer, reuse [AnswerMarkdown](../../../src/components/Markdown.tsx). It binds numbered citations to that answer's sources and shares the link preview across reading surfaces. Check changes to this behavior with the [citation browser test](../../../scripts/test-web-citations-ui.mjs). [Rare UI's Web Search example](https://www.rareui.com/components/websearch) illustrates reading a source in place.
- When adding a button or changing its spacing, distinguish the icon-to-label gap from the padding between its content and border. Inspect both on the actual control along with its hit area and focus state. The [VibeHub button diagram](https://www.vibehub.xin/item/button) shows those measurements.

User decisions define the target. Runtime CSS defines implemented values. DESIGN.md records the intended roles and a checked token snapshot. A mismatch is migration work, not permission to silently change the user's direction. Generic design skills may improve the method but do not replace project references.

## Choose by purpose

| Surface | Reference and constraint |
| --- | --- |
| Tools, menus, property panels | More (`src/App.tsx`, `data-toolbar-more-panel`) and Object Format (`src/components/SelectionToolbar.tsx`) establish the card, control, section, and action language. Reuse their single boundaries and restrained selection states. |
| Conversation and material reading | Share card and text roles; preserve reading rhythm, wrapping, speaker distinction, and material identity. |
| Canvas objects and overviews | Separate canvas-space geometry from screen-space type. Preserve graph footprints, context direction, semantic zoom, and editing protection. |
| Collection browsing | Use the [collection page profile](../../../DESIGN.md#collection-pages), including inside a page-sized dialog. Bind the current scope, sections, item names, metadata and actions to the shared recipe. Check their relative emphasis and spacing together. |

Use the [semantic type roles](../../../DESIGN.md#typography), [Chinese mixed-text spacing](../../../docs/reference/visual-spacing.md#中文与数字混排) and existing color, spacing, radius and shadow tokens. Read actual values from `src/index.css` and scoped conversation aliases from `src/components/ConversationSurface.css`. Do not create another value table in this skill.

Treat a control as a composition: type, icon, hit area, padding, shape, and states. Treat a panel as a composition: header, fields, groups, and actions. Reuse an existing component or recipe before introducing a new one. Apply concentric corners to genuinely nested contours. Document a necessary exception with its purpose and surface, rather than making it a universal rule.

Apply [component layout and canvas zoom](../../../DESIGN.md#component-layout-and-canvas-zoom) to width pressure. Keep primary actions aligned, allow prose and status to wrap, and use the shared density and action overflow rules. Visual-only work keeps controls and interaction routes in place. Do not shrink ordinary controls or long text to metadata size. Editing and display use the same text role. Theme changes preserve geometry.

## Implement and verify

1. Identify affected surfaces and check for concurrent edits before changing shared files. Read only the relevant rules and references.
2. Update the owning token or component within scope. Keep ports, drag targets, focus, drafts, undo, and explicit-submit semantics intact.
3. Run `node scripts/check-design-system.mjs` for UI style or design-snapshot changes. After reviewing an intentional token change, `--write` updates mapped snapshots only; review prose and sidecar snippets separately. Never use synchronization to conceal a regression.
4. Render the changed surface at its relevant widths, themes, languages, and zoom levels. Check competing emphasis, repeated borders/fills, icon weight, grouping, wrapping, and editing states. A numerically correct layout can still be visually incoherent.
5. Run the targeted checks from the acceptance reference and report what passed, what was visually inspected, and any remaining limitation. Do not claim whole-site coverage from a specimen or one route.

For collection pages, run `npm run hierarchy:check` and the [collection acceptance checks](../../../docs/reference/design-acceptance.md#集合浏览页的层级验收). Inspect the live page with results, an empty group and narrow navigation.

Keep `DESIGN.md` authoritative for visual meaning, CSS authoritative for runtime values, and `.impeccable/design.json` a derived preview. Update references when a confirmed shared rule changes; avoid appending every local exception to this entrypoint.
