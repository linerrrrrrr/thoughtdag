---
name: ThoughtDAG
description: Editable conversations on an infinite context graph.
colors:
  accent: "#6B5CE7"
  accent-strong: "#5A4BD6"
  action: "#6251D8"
  action-strong: "#5141BF"
  warm: "#E08A3C"
  trace: "#F59E0B"
  danger: "#B91C1C"
  danger-wash: "#FEF2F2"
  danger-action: "#BE2429"
  danger-action-strong: "#A61D24"
  success: "#14683E"
  success-wash: "#EFFAF2"
  warning: "#854607"
  warning-wash: "#FFF8E9"
  info: "#036085"
  info-wash: "#EAF6FC"
  approval-action: "#FCC84B"
  approval-ink: "#422202"
  warm-ink: "#87420F"
  highlight: "#FEF3C7"
  highlight-ink: "#854607"
  material-table-ink: "#196B3E"
  surface: "#F4F5F7"
  card: "#FFFFFF"
  wash: "#EBEEF3"
  line: "#CDD3DD"
  line-strong: "#939FAF"
  ink: "#202632"
  ink-muted: "#515E70"
  ink-faint: "#5D6B82"
  material-markdown: "#FFFCF5"
  material-markdown-line: "#DBCEAE"
  material-markdown-ink: "#866424"
  material-file-line: "#B7C8DC"
  material-file-ink: "#456986"
  material-file-wash: "#EBF1F7"
  dark-accent: "#A79FF4"
  dark-accent-strong: "#B9B2F7"
  dark-warm: "#E3A45E"
  dark-trace: "#D9A83E"
  dark-danger: "#F0A29A"
  dark-danger-wash: "#3A2723"
  dark-success: "#93CCA0"
  dark-success-wash: "#24382C"
  dark-warning: "#F2D18C"
  dark-warning-wash: "#3B3220"
  dark-info: "#8ED5F4"
  dark-info-wash: "#213746"
  dark-approval-action: "#D9A83E"
  dark-warm-ink: "#F4BB80"
  dark-highlight: "#4A3E26"
  dark-highlight-ink: "#F2D18C"
  dark-material-table-ink: "#93CCA0"
  dark-surface: "#171B22"
  dark-card: "#222833"
  dark-wash: "#2B3240"
  dark-line: "#465164"
  dark-line-strong: "#728098"
  dark-ink: "#E9EDF4"
  dark-ink-muted: "#BAC3D2"
  dark-ink-faint: "#A1AFC1"
  dark-material-markdown: "#2C2922"
  dark-material-markdown-line: "#655A40"
  dark-material-markdown-ink: "#D5BB83"
  dark-material-file-line: "#485E76"
  dark-material-file-ink: "#A9C7E3"
  dark-material-file-wash: "#2A3748"
  conversation-surface: "#FFFFFF"
  conversation-user-bg: "#EDF2FA"
  conversation-user-ink: "#263851"
  conversation-line: "#CDD3DD"
  conversation-muted: "#515E70"
  conversation-composer-bg: "#EBEEF3"
  conversation-code-bg: "#EBEEF3"
  dark-conversation-surface: "#222833"
  dark-conversation-user-bg: "#263B58"
  dark-conversation-user-ink: "#E6EEFB"
  dark-conversation-line: "#465164"
  dark-conversation-muted: "#BAC3D2"
  dark-conversation-composer-bg: "#2B3240"
  dark-conversation-code-bg: "#2B3240"
typography:
  meta:
    fontSize: "0.75rem"
    fontWeight: 400
    lineHeight: 1.5
  control:
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.5
  body:
    fontFamily: "'Inter Variable', 'Noto Sans SC', -apple-system, 'PingFang SC', 'Microsoft YaHei', 'Hiragino Sans GB', 'Segoe UI', sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.75
  title:
    fontSize: "1rem"
    fontWeight: 600
    lineHeight: 1.5
  heading:
    fontSize: "1.125rem"
    fontWeight: 600
    lineHeight: 1.5
  section:
    fontSize: "1.25rem"
    fontWeight: 600
    lineHeight: 1.4
  page:
    fontSize: "1.5rem"
    fontWeight: 600
    lineHeight: 1.333333
  mono:
    fontFamily: "'JetBrains Mono Variable', 'SF Mono', 'PingFang SC', monospace"
rounded:
  port: "2px"
  tag: "4px"
  control: "6px"
  content: "8px"
  node: "14px"
  overlay: "12px"
  panel: "14px"
  toolbar: "15px"
  conversation: "14px"
  conversation-inner: "13px"
  conversation-bubble-corner: "4px"
  conversation-bubble: "8px 8px 4px 8px"
  conversation-code: "8px"
  conversation-send: "50%"
spacing:
  compact: "4px"
  tight: "6px"
  related: "8px"
  inset: "12px"
  standard: "16px"
  content: "20px"
  canvas-inset: "16px"
  surface-inset: "16px"
  toolbar-inset: "8px"
  control-gap: "4px"
  section-gap: "12px"
  control-size: "32px"
components:
  button-primary:
    backgroundColor: "{colors.action}"
    textColor: "#FFFFFF"
    typography: "{typography.control}"
    rounded: "{rounded.control}"
    padding: "6px 16px"
  button-primary-hover:
    backgroundColor: "{colors.action-strong}"
  button-secondary:
    backgroundColor: "{colors.card}"
    textColor: "{colors.ink}"
    typography: "{typography.control}"
    rounded: "{rounded.control}"
    padding: "0 12px"
    height: "32px"
  composer:
    backgroundColor: "{colors.wash}"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.content}"
    padding: "10px 16px"
  view-switch:
    backgroundColor: "{colors.card}"
    rounded: "{rounded.control}"
    padding: "2px"
    height: "32px"
  provenance-tag:
    textColor: "{colors.accent}"
    typography: "{typography.control}"
    rounded: "{rounded.tag}"
    padding: "2px 6px"
  thought-node:
    backgroundColor: "{colors.conversation-surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.conversation}"
    width: "520px"
  markdown-node:
    backgroundColor: "{colors.material-markdown}"
    textColor: "{colors.ink}"
    rounded: "{rounded.node}"
  file-node:
    backgroundColor: "{colors.card}"
    textColor: "{colors.ink}"
    rounded: "{rounded.node}"
  focus-panel:
    backgroundColor: "{colors.conversation-surface}"
    textColor: "{colors.ink}"
    rounded: "0px"
    width: "520px"
  conversation-user-message:
    backgroundColor: "{colors.conversation-user-bg}"
    textColor: "{colors.conversation-user-ink}"
    typography: "{typography.body}"
    rounded: "{rounded.conversation-bubble}"
    padding: "12px 16px"
  conversation-answer:
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    padding: "0"
  focus-user-message:
    backgroundColor: "{colors.conversation-user-bg}"
    textColor: "{colors.conversation-user-ink}"
    typography: "{typography.body}"
    rounded: "{rounded.conversation-bubble}"
    padding: "12px 16px"
  conversation-composer:
    backgroundColor: "{colors.conversation-composer-bg}"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.content}"
    padding: "12px"
  node-metadata-editor:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    rounded: "0px"
    padding: "8px 0 12px"
  node-summary-preview:
    backgroundColor: "{colors.conversation-surface}"
    textColor: "{colors.ink}"
    typography: "{typography.control}"
    padding: "16px"
---

# Design System: ThoughtDAG

## Overview

ThoughtDAG is an editable conversation canvas: readable question-and-answer cards, directional context edges, and a continuous reading panel. Cool neutral canvas controls keep graph structure legible; purple identifies conversation edges and selection. Conversation cards and the reading panel share the canvas tool cards' surface and boundary roles, with right-aligned blue user messages and plain assistant text.

This is the application design contract and its implemented token snapshot, not a completed accessibility audit or a claim that every detail was individually approved. Rounded corners are welcome when outlines, dividers, and accents join coherently.

### Authority and maintenance

The user's confirmed direction defines the target: the interface uses the former 75% browser-view density. Controls retain a 14px logical type role and reading text a 16px logical role at the default root size; screen-space interface surfaces display them at 10.5px and 12px respectively at 100% browser zoom. More and Selection Properties establish the tool-card language. A component's incumbent value does not become a rule merely because it exists. When implementation differs, identify the affected role and migrate it within the requested scope.

`src/index.css` owns the shared runtime values; scoped conversation variables alias those roles in `ConversationSurface.css`. The frontmatter is a portable snapshot, checked by `node scripts/check-design-system.mjs`. After reviewing an intentional token change, `--write` synchronizes mapped fields while preserving prose and unmapped component recipes. The check covers core type, color, spacing, and radius mappings; it does not certify every override or rendered composition. Review component examples in `.impeccable/design.json` when their owning styles change. That sidecar is a derived preview, not another source of visual decisions.

The project skill at [.agents/skills/thoughtdag-design-system/SKILL.md](.agents/skills/thoughtdag-design-system/SKILL.md) routes UI work through this contract. The [acceptance guide](docs/reference/design-acceptance.md) selects checks by impact. Run the development server and open `/design-system.html` for a live specimen using application styles; verify the actual changed feature as well. The specimen uses illustrative content and local state, without writing to a user's canvas.

The TD application mark lives in `public/favicon.svg`. After editing it, run `npm --prefix desktop run icons` to refresh the desktop, website, documentation, video and social assets. Run `npm --prefix desktop run icons:check` to verify the copies and raster sizes against the source.

Run `npm run storybook` and open **目录 → 查找组件** for the development component catalog. Each card has a stable URL. Dedicated specimens run application components with local example data. Select an element in the preview to see its computed font size, line height and corner radii alongside the CSS declaration. The source table and reverse token index cover the component's declared rules, including other interaction states. [Component catalog](workbench/catalog.ts)

Edit a component, its styles, or a desktop status page in the product source. Existing specimens update in the running workbench. The catalog is generated on startup, as its inputs change during development, and when building the standalone workbench with `npm run build-storybook`. Public components discovered in `src/components` get a source card. A component without a dedicated fixture links to the product page. To preset a particular interaction or data state, add a fixture with its Chinese title and description in the [example group](workbench/examples). Named internal parts may be cataloged separately in the group's `*-surfaces.json` or [workspace surface list](workbench/surfaces.json).

`npm run storybook:check` checks the generated files without writing them. Set `STORYBOOK_URL` to the running workbench for the browser checks in `scripts/test-workbench-catalog.mjs`, `scripts/test-component-workbench.mjs` and `scripts/test-workbench-canvas.mjs`.

A picked part's name identifies its subject and its role. For a single field, the title row, label, current value, slider, and numeric input each have a distinct name. Link the visible label, controls, and readout using native HTML or ARIA relationships so the field keeps its identity when the value changes. Point selection, area results, and catalog specimens share these names. Registered controls also identify the particular action or option within their component. Check the title against the outline of the actual target.

### Surface profiles

| Surface | Shared language | Purpose-specific behavior |
| --- | --- | --- |
| Tools and settings | More/Selection Properties surfaces, control/title roles, common selection and focus vocabulary | Compact groups, explicit actions, responsive overflow; controls remain reachable |
| Reading | Shared card, text, inset, and outline roles; body and Markdown hierarchy | Continuous prose, speaker distinction, local code scrolling, readable line width |
| Canvas | Shared object identity and full-detail reading roles | Canvas-space geometry, bounded screen-space overview compensation, stable node positions and saved dimensions, and editing protection |
| Collection browsing | Page title, collection heading, item name, metadata, and primary action | The current scope leads into a named group of items. Navigation and file utilities support browsing. See [Collection pages](#collection-pages). |
| Product entry | Registered display title, composer and control roles | The wordmark identifies the entrance. The composer starts the first question. |

Choose the role before choosing a size. A component recipe includes type, icon, hit area, padding, shape, and states together. Separate visible icon size from hit area. Apply concentric corners only to genuinely nested contours. Maintain optical balance across Chinese, English, and icons; repeated borders, fills, and shadows must not give auxiliary controls the weight of the primary task.

Theme changes preserve geometry. Width pressure is handled through wrapping and the existing disclosure/overflow rules. Necessary exceptions state their purpose and scope in the relevant section; they do not introduce an independent visual system. This application contract does not restyle the marketing website or coordinate-based diagrams without a task that includes those surfaces.

### Canvas reading workspace

The docked reader and its expanded view use a tool-card header above a neutral work surface. Markdown node content and its editor share the continuous background and text column of the reader. The Markdown node icon in the header carries the material identity. Questions use the conversation's user-message fill and original documents retain their own page colors. Check the surfaces together on the full canvas in both themes.

Place the material name at the leading edge and the window controls at the trailing edge. Keep the current activity visible by name. Markdown nodes accept edits directly from the reading surface, including its blank space. PDF pages offer their annotation tools, images offer clipping and zoom, links open their source, and conversations switch between the question and answer. Native document formatting stays next to the editable page. At narrow widths, the activity controls can occupy a second row.

In reading mode the document uses the full height below its header. Ask and the list of related questions sit in the header, alongside access to the source node on the canvas. A thread offers Follow up beside its title. Choosing Ask or Follow up opens one composer at the bottom. Editing a Markdown node opens a compact bottom row with save status, Cancel and Save, reachable while the text scrolls. Dismissing the editor preserves its session draft. Follow the [editing and dismissal contract](docs/reference/interaction-contract.md) for explicit commits and focus.

Side chats save a passage and its replies with the node. A speech bubble with three dots identifies the tool, the saved chats beside the node’s reader action, and the open chat. The window title bar switches between conversations. A separate quote row keeps the selected text in view and offers a shortcut back to the source. The open sheet and its AI settings move with the node and use the full conversation reading scale for prose, controls, and hit areas. The sheet sits above canvas controls and fits the available pane on smaller screens. In the reader the same conversation uses the reading panel's density.

A fine accent line follows the exact passage through wrapping, scrolling and zoom. Three dots interrupt the line once per passage, echoing the chat icon. Hover, keyboard focus and the open chat add a light fill to the matching words. Only the underline accepts clicks, leaving the text available for selection. PDF pages and DOCX previews use the same mark. Page edges and labels remain clear for document actions, including the canvas question bubble and the square comment bubble. The native document editor owns its selection and commands. A hidden or unavailable passage keeps its chat in the node header.

### Collection pages

Classify a surface by what the user came to do. A screen for finding and opening objects uses the collection profile, including when it opens over the canvas as a modal. The dialog owns focus and dismissal. The collection owns the visual hierarchy inside it. A short confirmation inside that page uses the dialog recipe. In product JSX, identify the collection's main landmark with `data-page-profile="collection"`. The first-question entrance uses `entry` and its registered display title.

Use the shared [collection stylesheet](src/design-system/collection-page.css) on the visible elements. The roles apply to list and grid layouts alike.

| What the user sees | Markup and role | Relationship to check |
| --- | --- | --- |
| Current scope | One `h1` with `data-collection-part="title"` | Uses page type. In the library the current path segment is the heading. The root is Canvas library. Inside a folder the root returns to the full collection. Counts stay with the directory and result groups. |
| Group of results | A named `section` with a `section-title` on its `h2` | Uses section type. Keep the heading adjacent to the results or empty message. |
| Object to open | `item-title` on its name, `metadata` on its details | The name uses title type. Counts and dates use muted meta type and sit directly under or beside the name. |
| Page actions | `primary-action` on the principal command when one is present, `utility` on supporting tools | Use one filled action per active scope. In the library, opening a card is the browsing task, New Canvas is the page command, and import/export are secondary. A drop target gains an accent when it receives a file drag. |

Place the header and result sections in `groups`, the heading and its content in `section`, and an item's name and details in `item-copy`. Mark the list or grid of objects with `items`. The shared gaps make the separation between groups larger than the distance from a heading to its contents. The closest spacing belongs to details of one item. Keep these relationships when navigation moves, labels wrap or the collection is empty. Product components own their grid columns, preview geometry and navigation layout.

Measure page insets from the main scrollport, inside the sidebar divider, scrollbar and dialog edge. The path and actions row, search toolbar and each row of results share both horizontal edges. Each populated folder occupies its own row. Its heading aligns with the grid and opens the folder. In the canvas library each side uses `clamp(16px, 2.5vw, 40px)` on desktop, 16px when the library container is at most 56rem wide and 12px at or below 24rem. These are logical CSS lengths before interface density is applied. At the start of the page the breadcrumb row sits 16px below the top. At the end of a scrolling page the final grid or empty message leaves 32px below it. A full final row in a writable canvas grid reserves the next row for creation. Short collections keep at least that bottom space.

Keep every stacked metadata row, including a clickable identifier, in the same `item-copy` group. Measure `--collection-detail-gap` between its rows. Align the identifier label and icon with the first line when the value wraps. The copy target extends beyond its visible content without adding to the layout height, and adjacent actions remain independently clickable. The canvas library uses a two-row grid: name beside creation date, then compact UUID beside Rename, Archive, Duplicate, Move and Delete at the bottom right. The UUID copies its complete value. Names truncate with an accessible full-name tooltip and support double-click inline editing; their first click cannot navigate away. An explicit overview button sits at the lower right of the thumbnail. Leave more space between the eight-character UUID and the first tool than between the grouped icons. The UUID label and value share a monospace face and baseline. Hover or focus replaces the label with the copy icon while the value stays in place. Within the library’s compact cards, use `--spacing-section-gap` horizontally and `--spacing-control-gap` above and below the control boxes to retain full-size targets and room for the preview. The library card uses a compact row of five full-size buttons. Their hit areas touch. Inset each button’s painted feedback by half of `--spacing-control-gap` to separate neighboring states. Leave at least `--spacing-surface-inset` between the identifier and tools at standard card width. Align the last icon with the date. Expanded overviews place Delete, Move, Duplicate, Archive and Rename at the bottom left, with Enter canvas at the bottom right. Archived items offer Restore in place of Archive. Narrow action rows wrap while keeping every action reachable.

The canvas library is a full-height pane on the left, with the working canvas visible at the right. Canvas cards and folder stacks share a 25:16 width-to-height ratio and a standard width of 320 logical pixels. The preview fills the space above the two fixed metadata rows. The search field aligns with the final column. Use the section gap between cards and twice that gap between groups. Reserve a minimum of 256 logical pixels for the directory before fitting up to four columns, including page insets, gaps and the scrollbar. The directory defaults to 352 logical pixels and can grow to 480 when space allows. The directory stays visible. Resizing it moves the outer edge and preserves the width of the results area. Only the directory has a separator. It supports pointer and keyboard adjustment, cancellation and a saved width. Double-click or Home restores automatic sizing. As the viewport narrows, keep the directory docked alongside three, two or one column. At 42rem and below, the directory stays above the collection with independent scrolling. The pane spans the viewport, with a centered results scrollport capped at 24rem per column. Cards scale proportionally to fill those tracks.

The sidebar starts with Back to canvas, followed by All canvases, every logical folder, Unfiled and Archived. Expanding a folder reveals its canvases. Empty folders remain available for browsing and dropping. Logical folders are flat and independent of attachment folders and workspace paths. Dragging a canvas previews its position with the prompt queue's magnetic motion: adjacent cards move, the original occupies an invisible slot and a copy follows the pointer. Do not draw insertion boxes, placeholder labels or a permanent drag guide. Release commits order and folder membership atomically; cancellation leaves the catalog untouched. Move to folder is directly available on canvas cards and sidebar rows. Folder Move up / Move down remains in the folder menu; canvas cards have no ellipsis menu or stepwise move commands. Archived uses the existing archive model; deletion retains its existing confirmation and storage semantics.

The library root opens as named folder sections. On desktop, show up to three individual canvases per folder. When the folder has more, its fourth slot is a stack of thumbnails that opens the entire folder. On narrower screens use the final available slot for the stack if the folder would wrap. Folder contents, search results, archived items and flat view show all matching cards in a grid of up to four columns. Flat view uses the same persisted custom order and shows each card's folder. Older catalogs without a saved order retain their update-time order until the first valid organization action. Search matches names and UUIDs within the current scope, which also determines import, creation and export destinations. The next free position after the last canvas is a card-sized creation button. Reveal it on hover or keyboard focus without moving the grid. When a row is full, start the next row at the first column. Keep intermediate folder previews to one row and leave stacks and archives unchanged. Activating this button or double-clicking other natural empty space creates one untitled canvas in the corresponding folder and leaves the active canvas unchanged. The new item itself confirms creation. Clicking a card's thumbnail or non-control body, or a sidebar canvas row, enters that canvas directly and waits for it to become active before closing the library. Only the explicit overview action opens its real node panorama without switching the active canvas. Dismissing the overview returns to browsing. See [layout and organization acceptance](docs/reference/canvas-library-layout.md) for interaction boundaries and persistence checks.

For any surface review, identify the first thing to read, the content it organizes and the principal available action. Check them together in the resting state, then in active and narrow states. On a tool this may be a panel title and a group of settings. On a reading surface it may be a document title and its prose. On a collection page, check the title, group, item and metadata as one sequence at the actual interface density. The [acceptance guide](docs/reference/design-acceptance.md#集合浏览页的层级验收) gives the checks for this profile.

### Interface density and coordinate spaces

`--ui-scale: 0.75` scales application chrome, side cards, reading panels, menus, dialogs, tooltips, and the empty-canvas entrance together, including icons, type, padding, borders, and radii. The following token tables describe logical CSS dimensions, before this density is applied. A 32px control displays at 24px, a 16px viewport inset at 12px, a 320px tool card at 240px, and a 520px reading panel at 390px. Browser page zoom still works on top of this default.

Settings → Appearance & controls → Appearance includes App zoom. At 100% the default density applies. The desktop control uses native page zoom and follows the View menu. In a browser, `--ui-zoom` combines the base density with the saved app zoom. React Flow uses the same extra factor for both camera translation and magnification. Detail thresholds and typography curves use the logical canvas zoom, so changing App zoom keeps the current representation. Browser shortcuts retain their own page zoom.

Body portals share the same density. React Flow cancels that ancestor scale at its coordinate root so graph positions, saved node dimensions, pointer gestures, and canvas zoom retain their existing meaning. Screen-space controls mounted inside React Flow reapply the interface scale once. Full conversation cards use the canvas typography preference for their reading surface and controls. Reduced cards apply the page’s interface density to their composition. Their positions and saved widths use canvas coordinates and their visible heights follow the displayed content.

DOM client rectangles and pointer coordinates are screen pixels; UI styles, scroll offsets, and stored panel widths are logical CSS pixels. Use `src/lib/ui-scale.ts` when crossing that boundary. UI viewport constraints use `--ui-vw`, `--ui-vh`, and `--ui-dvh`, so cards can use the available window without a second reduction. The reading panel's 960px logical collapse threshold corresponds to 720px on screen at the default density. Preserve explicit-submit, dismissal, drafts, and undo behavior when adjusting scale.

**Key Characteristics:**

- Stable graph geometry across interaction and appearance.
- Compact controls, readable content, and restrained overlay depth.
- Distinct start, Markdown, and file identities at every semantic zoom tier.

## Colors

Primary purple carries mainline edges, selection, and the start-node identity. Filled primary actions use `action` and `action-strong` with white text.

### Visual states

Use `success`, `info`, `warning` and `danger` for status text and marks. Pair each with its matching `-wash` role for a tinted surface. Preserve a label, shape or icon that identifies the outcome in both themes. Destructive confirmation and stop buttons use white on `danger-action`, with `danger-action-strong` on hover. Approval uses `approval-ink` on `approval-action` inside the warning panel.

Hover, selected, expanded, disabled and busy appearances retain their existing control boundaries. A persistent selection remains distinguishable on hover. Switching themes preserves position, size, icon identity, stroke weight, labels and control state. Only the lighting choice itself changes selection. Shared text and status pairs have a minimum contrast of 4.5 to 1. The accent used for an active outline or icon needs 3 to 1 against its surface.

Preserve source-paper colors, tutorial illustrations, syntax highlighting, data legends and user-assigned graph colors within their own content. Surrounding tools still follow the application theme. The [visual checks](docs/reference/rule-coverage.md#visual-states) exercise these boundaries.

Conversation nodes share one visual identity. A start is derived from the absence of incoming conversation edges; other graph branches use the same node and edge styles. Single and multiple node selections use the same purple context highlight: structural routes and single-node references preserve their solid or dashed identity, and references stop at their source. Multiple selections show the union of their contexts. Archived content is excluded, while paths through an archived node remain visible when they carry a contributing ancestor or reference. Danger colors identify destructive actions. Markdown nodes use warm paper and a muted ochre label; file nodes use cool borders and blue-grey identity marks, with extension-specific icon treatments. The trace token also maps legacy stored colors and supports text highlights and illustrations.

Neutral surface, card, wash, line, and ink roles establish canvas, reading, hover, boundary, and text hierarchy. The `dark-*` entries record the same CSS roles under the dark-theme selector; they are appearance overrides, not additional semantic categories. Grid paper has a slightly cooler light canvas background in the source.

The `conversation-surface`, `conversation-line`, and `conversation-muted` colors alias the shared `card`, `line`, and `ink-muted` roles; composer and code backgrounds alias `wash`. Thought cards, their metadata editor, and the focus panel therefore follow More, Selection Properties, and the layout inspector in both themes. The frontmatter records the resolved light and dark values. The blue user-message surface identifies the speaker; it does not replace graph selection or the material-file identity. Assistant answers share the surrounding card surface. Material nodes and graph accents retain their existing palettes.

## Typography

Use the shared body family for interface and reading content; use the mono family for file extensions, code, and technical identifiers. Chinese fallbacks remain in the shared family stack. Estimated token counts use the body family with tabular numerals and the complete word `tokens`.

Typography is assigned by purpose, not by component. The source tokens are `--text-meta`, `--text-control`, `--text-body`, `--text-title`, `--text-heading`, `--text-section`, and `--text-page` in `src/index.css`, each paired with a `--line-height` token. At the default 16px root size, meta is 12px/18px, control is 14px/21px, body is 16px/28px, title is 16px/24px, heading is 18px/27px, section is 20px/28px, and page is 24px/32px. The title and heading roles use weight 600; body and metadata use 400, with 500 available for emphasized controls. Compatibility utilities retain their ordinary meanings: `text-xs` is 12px, `text-sm` is 14px, and `text-base` is 16px; authored application UI uses the semantic roles.

Buttons, menus, labels, short form fields, disclosures, and explanatory text share the control role across cards, panels, and settings. Reserve meta for short dates, counts, statuses, and technical identifiers. Questions, answers, activity prose, Markdown node content, source reading, and multiline editors share body, including the same text before and during editing. Compact card and panel headings use title, large dialogs use section, and page headings use page. Markdown h1/h2/h3 use page/section/heading consistently in every reading surface. Narrow layouts wrap or move secondary content rather than introduce smaller component-specific text.

At the default root size, a full conversation’s question and answer use `bodySize × min(zoom, 1)^bodyExponent` screen pixels. The defaults of 16px and exponent 1 give 8px at 50% and 16px from 100% onward. The card header, disclosures, inline editors, action buttons and timestamps scale together with the prose, including their icons and hit areas. At default settings from 100% through 200%, body, control and metadata text appear at 16px, 14px and 12px respectively. The outer card and graph handles use canvas coordinates. The focus panel uses its screen-space reading role and interface density.

Overview names use title with weight 600, summary previews use control, compact names use control with weight 500, and file identities use meta. Reduced cards apply interface density divided by the larger of canvas zoom and the lower compensation bound (0.32 for summary, 0.22 for compact). Summary titles and previews additionally follow `max(zoom, 0.32)^summaryExponent`. The default exponent of 0 keeps summary text at interface size from 32% onward. Below the lower bound the composition shrinks with the map. Canvas typography is a local viewing preference shared across projects.

Tutorial SVG diagrams and the timeline ladder register their own coordinate-dependent type scales. Original HTML, PDF and office documents retain their authored typography inside a registered reader surface.

### Registering application typography

Register each component or function that renders application UI in `src/design-system/typography-registry.json`. Its ordinary children inherit the current surface and use semantic text roles. When the coordinate system changes, register the owning element and its policy in `typography-canvas.json` or `typography-interface.json`, and place the corresponding `data-type-surface` on that element. The runtime styles for these boundaries load through `typography-surfaces.css`. All three node input layouts render the same registered input surface. The incoming context source inspector uses the screen portal policy. A draft node’s API and Agent source lists, model lists and model parameters follow the full conversation’s reading curve. This scales the complete menu, including spacing, icons and hit areas. The homepage composer and the focus panel use their own interface density for the same controls.

The source check discovers React renderers, DOM and canvas render paths, styles, and application HTML entries. It runs before the app build, at Vite startup, and during source edits. The desktop startup screens and authorization callback load their registered stylesheet independently of the main bundle. The public website and documentation use their own typography. Run `npm run typography:check` for file and line diagnostics. Run `npm run test:typography-gate` to remove and restore the real dock marker in an isolated copy and exercise the build and development server.

## Layout

The [overlay placement register](docs/reference/overlay-placement.md) records where each surface opens, its entry points, how it responds to limited space, and which surfaces can stay open together. The searchable reference reads from [overlay-placement.json](src/design-system/overlay-placement.json). Entries with a proposed change also describe the current implementation.

In Settings, the space between a label and its hint is the smallest. A group heading sits close to the first control, sibling rows have a regular interval, and a larger space marks the next section. A divider shares that space between its two sides. The [settings spacing registry](src/design-system/settings-spacing.json) records each rule, its upstream basis, its logical CSS size, and the selectors that apply it. See the [maintenance and acceptance guide](docs/reference/settings-spacing.md).

Selection Properties places Width and Height on separate rows, with labels on the left and equal-width inputs aligned to the right content edge, retaining the card's 16px horizontal inset and 12px row gap. A selection with differing dimensions shows each axis's minimum~maximum range. Entering one number still applies that dimension uniformly. On nodes, Lock aspect ratio has its own row below the dimensions. The 1.618∶1 and Show full answer buttons fill the next row in two columns with a 4:5 width ratio. Both labels are centered with their icons. Restore height replaces Show full answer in the same space. Frame and coordinate fields retain their existing layout.

The infinite canvas is the primary spatial model. Automatic layout follows context-arrow order: vertical conversation chains share a column from top to bottom; horizontal chains share a top-aligned row from left to right. Manual alignment and distribution operate on the selected spatial objects without chain, direction, or collision restrictions; negative distribution gaps are allowed, and context wiring stays unchanged. Selection properties place Layers beside Align, with Bring forward, Send backward, Bring to front, and Send to back as immediate undoable actions. Single and multiple selections use the same commands; their relative stacking order is preserved. Layer edits persist without changing geometry, graph creation order, frame membership, or context. Selecting an object does not raise it above its saved layer. Untouched frames retain their size-based background order; explicit layer edits override it, and new cards appear above existing objects. The layout tool offers manual, chain, or layer arrangement, direction, spacing, and default routing. Preview does not persist graph changes; Apply creates one undo step. Semantic zoom changes detail between working cards, named map cards, and compact names while preserving node positions, saved dimensions, and settled port directions. Compact and summary cards use their natural content height; ports and selection bounds follow the visible boundary.

With Lock aspect ratio enabled, typing Width immediately updates the displayed Height, and typing Height immediately updates Width. The last edited axis drives the change. Multiple nodes each retain their own ratio and show a range when their derived dimensions differ. Enter or leaving the geometry editor commits valid fields as one reversible edit. Escape cancels pending dimensions. The lock and size actions first apply pending fields under the previous ratio in the same undo step. The 1.618∶1 button retains each node's width and sets a fixed height of width divided by φ, subject to the node minimum. An active lock then follows the new ratio.

The workspace has three columns. Docked material fills the left column, the canvas fills the available center, and node details fill the right column. Each reading column meets its outer window edge and the full height of the workspace. A single straight divider runs along its canvas-facing edge. Dragging that divider adjusts the column width, and a double-click restores the default. The hit area stays transparent, with a column-resize cursor while hovering or dragging. Closing a column gives its space back to the canvas. With limited room, the material reader folds to a full-height strip or opens in its centered reading mode.

While either reading column opens, closes, or changes width, the same point on the graph stays at the center of the visible canvas at the current zoom.

The project/session group, action toolbar, material palette, zoom controls, minimap, and export dock use the (16px) inset within the canvas column. Toolbar shells use (8px) padding around (32px) controls, with (4px) between controls; the material and zoom rails therefore share a (50px) width. Both top groups share a (50px) row height and remain on one line. As available canvas width decreases, controls shorten their labels and move secondary entries into More; open tool panels and drafts remain mounted. Dropdowns and search remain outside that row's flow.

The left toolbar groups the canvas switcher with Canvas files when a local file host is available. The full layout labels the file button. The compact and overflow layouts show its folder-tree icon, and the minimal layout moves it into More. The default model follows the canvas group, then Tasks and usage, with transient session status at the end. The model picker lists models by source and links directly to Answer model settings. API providers and agent runtimes each form one source group. The current model’s group starts expanded, falling back to the first available source. A single image-input icon on the source covers all its models when they share that capability. The right toolbar owns navigation, canvas chat, search, Detail, Layout, Settings, More, and history. Automatic backup is available inside More at every toolbar density. Toolbar cards, canvas chat, object geometry, and layout inspectors use the toolbar docks described in [Toolbar and card visibility](#toolbar-and-card-visibility).

Tasks and usage stays in the upper-left toolbar even on an empty canvas. Its activity icon shows the number of active tasks across canvases. The card opens below the toolbar, lists each task with its canvas and shows the connected subscription’s remaining allowance. Choosing a task closes the card and brings its node into view. On workspaces narrower than 368 logical pixels the minimal header halves its usual control gap to keep both toolbars on one row with full 32px hit areas.

Settings opens as a centered modal with visible outer margins, including when the reading panel is open. Its desktop frame is capped at 1216px wide and 880px high before interface density is applied, keeping the same dimensions when switching categories. On desktop the left rail contains the Settings title and grouped navigation. The right pane aligns the page heading, fields and footer to one inset. Related labels and controls share a row, with previews beside their controls when space permits. Only the form scrolls. On narrow screens the title, category selector and close button share one header, and previews follow their controls. The backdrop isolates pointer input and keyboard focus.

The Canvas group contains Appearance & controls, Node display and Connection routing. Models and tools contains Answer model, Agent execution, Decision model and Search, vision & memory. Answer model includes API connections. Agent execution separates Local connection, Current canvas and Device defaults with the shared section spacing and title role. The active canvas’s working directory appears when the local folder service is available, followed by its approval settings once the model connects. Their current values share the form’s control column with the device-wide default reasoning effort. The effort explanation follows the complete field row so longer text does not compete with the control. Narrow layouts stack labels above values without reducing their text role.

Connection routing pairs the default path with an example layout. The path is a device preference. The example changes only the sample, which uses the canvas router with isolated topic bounds. Offer offset, near-level and stacked examples. Keep curve bend, turn timing and straight length visible together, or corner radius and straight length for elbows. Name the visible effect and explain its direction. A low turn timing value still leaves the port at a right angle. Show any shortened lead in the sample without overwriting the requested value. Keep the avoidance switch and its clearance example together. On narrow screens place the example under its layout choices, followed by the corresponding controls. The reset action applies to routing preferences and their drafts only.

Top toolbar corners follow the nested controls concentrically: the (6px) control radius plus (8px) padding and the (1px) shell border gives a (15px) outer radius. Keep this inset equal on every side, including compact layouts. Project, source-session, and model entries use borderless resting states with hover, expanded, and keyboard-focus feedback. This applies Apple's [concentric corner principle](https://developer.apple.com/videos/play/wwdc2023/10076/) to the existing desktop control scale, rather than importing spatial-input target sizes.

The action toolbar separates functional groups with 16px gaps and uses 4px between related controls. Selected modes and open tools share the same 9% accent fill and accent text while retaining their distinct ARIA semantics. Open tools keep this feedback on hover, including the model button. Non-default detail settings use a small accent dot instead of a persistent filled trigger. The detail trigger uses a short label. Its tooltip and accessible name identify the current setting. A confirmed marquee or mixed selection displays object types in its own contextual toolbar with the same selection feedback.

Search is subordinate to the toolbar: its 40px input row uses 14px regular text, a short placeholder, and a single enclosing focus boundary without an added shadow or nested ring. The 14px keyboard instructions appear below results only and describe the input for assistive technology. Search remains outside the toolbar row and retains its existing selection, location, and dismissal behavior.

Double-clicking the non-interactive node header opens its focus panel, switches to that node, or closes the panel if it already shows that node, retaining session drafts; the details icon follows the same toggle behavior without changing canvas selection, while the context-menu entry explicitly opens details. The focus panel has a default width matching the thought card; it is resizable from (380px), constrained to the viewport, and capped at (70vw). Its left edge can be dragged to resize, with a resize cursor and no visible grip, hover fill, or tooltip. Windows below (960px) automatically close the panel while retaining selection and session drafts; expanding the window does not reopen it. Reading sections, metadata, inspection sections, and the header share a (16px) horizontal inset at every panel width; the content uses the available panel width and reflows as the panel is resized. The header has a (56px) minimum height and (12px 16px) padding. The outer shell and conversation layout do not scroll, including when focus or scrollIntoView reveals a nested control; only the metadata, question, answer, and inspection regions scroll internally. The fixed content frame has (12px) vertical padding; metadata ends with a (12px) gap, and question and answer sections each end with a (16px) gap. Narrow panels retain their insets and message padding while widening user messages to (94%). Answered nodes have no pinned composer; the content frame fills the space below the fixed header.

Conversation cards have three regions: a draggable status/action header, a full-width name-and-summary section, and the question-and-answer body. At standard density the working header has a (52px) minimum height. The main row groups the fold control, execution source and model, token usage, and actions in that order. Node numbers stay off the card at every detail level. The node context menu provides **Copy node number** for pasting a reference such as `#5`. Where space permits the header shows the token estimate followed by the wrench and tool-call count on the same line with a (12px) gap. A (6px)-high composition bar with a continuous (1px) neutral perimeter below spans the full group width, with a (104px) minimum group width. The token count, bar, tool mark, and surrounding header remain drag targets. The metadata section shares the card’s horizontal inset, a bottom divider, and a background mixing (40%) wash with the card surface. Its folded entry has a (38px) minimum height; the expanded fields use (12px) gaps and (8px 0 12px) padding with no inner border, radius, or filled card. Working conversation bodies share the card inset. User messages use (12px 16px) padding with no extra top margin and a (16px) gap before the answer. They align right and occupy at most (88%) of the card reading width, increasing to (94%) in narrow cards; panel messages use (90%) before their narrow override. Assistant text uses the full reading width without another padded box.

Follow-up instructions in the activity history use the same bubble shape, padding, type and width limits as the original question on each surface. In both collapsed and expanded history, use the related gap (8px) between consecutive instructions and the surface inset (16px) before and after the group. Leave at least the related gap between the bubble and the scrollbar, counting any inset the reading surface already provides.

The token total, composition bar, and optional tool-call count share one click target and one Tab stop. Clicking the group or pressing Enter or Space while it has focus opens a read-only breakdown. Hover and focus alone keep it closed. The pointer can travel from the trigger into the card to read it. Moving outside the trigger and card, clicking outside, or pressing Escape dismisses it. Dragging from the group moves the node without opening the breakdown.

The estimate covers the current turn’s saved question, answer, tool records, and recorded thinking. The breakdown lists their estimated token counts and shares of the total. Ordinary attachments and upstream context are excluded. API billing uses a separate measure. Missing thinking is shown as unrecorded and contributes no segment. Muted purple, blue-grey, ochre, and teal identify the four parts in both themes. The bar uses one hard-stop linear gradient clipped to the padding box inside a continuous (1px) neutral perimeter. The tool indicator shows its wrench icon and count.

Material cards and overviews use the shared canvas inset. Compact names and their (32px) actions share a vertical center, including wrapped names. Action icons use (16px). Conversation summaries keep a two-line title and a three-line preview. All reduced cards, including manually collapsed conversations and template cards, use their visible content for height until their own top or bottom edge is adjusted. Their manual height is independent of the saved full-card height. Full detail restores saved dimensions. Editing, pending approvals, active workflows and unsaved native document sessions retain the working surface; idle native documents follow the ordinary detail preference. Positions, saved sizes and context-arrow ordering do not change merely by switching presentation.

### Component layout and canvas zoom

A question created from an output port inherits the source card's width at creation, including when the source is a material card. A card created on blank canvas takes the arithmetic mean of the existing widths of its own kind across the current canvas, including cards outside the viewport. Frames are excluded. With no matching cards, blank-canvas creation uses 700 canvas units. Placement uses the resulting width. Duplicating cards and importing a saved canvas preserve their recorded widths.

Semantic zoom selects the full, summary or compact representation. Within the chosen representation, compare available width and control sizes in the same coordinate space. A camera zoom and a node resize that yield the same available width, content and control scale must yield the same arrangement. Editing and active approval sessions keep their working representation. Screen-space toolbars and readers follow their own container width.

The canvas and reading panel share a single-row question toolbar for both first asks and revisions. The chat bubble follows scholar search. Send and revision Cancel stay directly available. As space tightens, change labels to named icons, then move auxiliary tools into More. Source and model controls join More only when their full hit areas would exceed the remaining width. In reading mode, the pencil sits below the question.

The highlights, materials and timeline overview headers keep the title, count, commands and close button on one row. Compact commands retain their accessible names. The highlights list previews each excerpt on one line, with its full text available on hover, keyboard focus or horizontal scroll. Verify the [painted bounds, row alignment and pointer targets](docs/reference/design-acceptance.md#layout-visibility) on the product surface.

Canvas cards use an 8px horizontal inset through 256 logical pixels of content width, 12px through 384, and 16px above 384. Measure the content column at its current reading scale, including any space reserved for an input rail. The header, metadata and body share the same alignment edge. Reserve the action hit areas before allocating space to optional labels. The conversation action row stays on one line. Keep fold and reading actions accessible, give Stop priority during generation, and collect secondary actions in a menu within the header when space is limited. Status lines and prose may wrap independently. Keyboard focus must follow an available control when an action is collected.

The canvas shell uses the smaller of the node radius token and 6% of the visible short side in canvas units. This uses the outline of the current representation, including its natural summary height. Nested contours account for the shell border in their own coordinate space. Screen-space panels retain their panel radius.

Measure separation between the painted edges of adjacent cards. In a column, the distance between their top edges follows the camera, while the first overview's height follows text, wrapping and controls. Below 44% zoom, overview padding and row spacing reduce with a separate layout factor, bounded at one quarter from 11% downward. At 32% or below, an overview column up to 224 logical pixels wide uses a single title line. A compact file puts its extension beside its name. Wider columns can still wrap. The rendered shell determines the ports and connection endpoints.

Settings → Node display plots the registered sizes in screen CSS pixels against camera zoom. Reading preferences, canvas geometry, and interface tokens each supply their own inputs. The chart and the effect preview evaluate the same property with the same sample bounds. See [dimension rules by surface](docs/reference/design-dimensions.md) and the [property catalog](src/lib/design-rule-catalog.ts).

References for these choices include [React Flow contextual zoom](https://reactflow.dev/examples/interaction/contextual-zoom), [Spectrum container spacing](https://spectrum.adobe.com/foundations/layout-and-structure/containers), [Fluent toolbar overflow](https://fluent2.microsoft.design/components/web/react/core/toolbar/usage/) and [Excalidraw’s bounded corner radius](https://github.com/excalidraw/excalidraw/blob/f4e5226a3d84d51758e5967c23674f3671c11ea5/packages/element/src/utils.ts#L528-L546).

### Mind map topics

Topics use the rendered title to set their height. The title has a line height of 1.375. Each side has 14 canvas units of horizontal padding and 6 of vertical padding. The inspector allows 4–24 horizontally and 3–12 vertically. Transparent borders reserve 3 canvas units on the center topic and 2 on each branch to preserve wrapping and port placement. A new topic or **Fit to text** uses a width up to 360 units. The manual minimum width is 84 units. On restore, keep the topic position and valid width and let the title reflow without the material card height constraint.

Camera zoom preserves the topic's line breaks, layout insets, size and ports. At logical zoom `z`, the title and inline editor use the base size times `√z` on screen. When zooming out, the title may use the available padding up to 1.35 times its original canvas size. The saved text continues to define the box while editing. A narrow or multiline title uses less compensation to stay inside its contour.

Topics sit flat on the canvas with a fine outline halfway between the topic color and the card color. Center and branch outlines use two thirds of the default line weight at every zoom. The default branch line is `clamp(0.5, 0.6√z, 0.6)` CSS pixels on screen. At 100%, the outline is 0.4px, the line is 0.6px and a selected or highlighted branch is 1px. A custom edge stroke preference still applies to the lines. Branches carry two-way context and have no arrows. Port marks and add/fold controls stop growing at 100%. Below that, the controls can use up to 1.2 and 1.4 times their original canvas size respectively. The selection inspector and floating toolbar stay at interface scale. Offline canvases share these display rules.

The center topic controls direction and spacing for its own tree. Compact, standard and relaxed layouts use gaps of 128/80/36, 200/110/45 and 256/152/68 canvas units respectively, measured from the center to the first level, between deeper levels and between siblings. **Fit map** frames the visible branches beside the inspector.

## Toolbar and card visibility

The left creation palette ends with New frame, Documents and Code. Documents and Code remain available on the empty canvas. Their icons share the other buttons’ center line, with a separate disclosure chevron. Each opens one vertical menu with aligned icon and text columns. A separator precedes the final settings action. Only the creation rows support drag placement. An empty document node has no file, a format choice includes a blank file, and new code nodes wait for an explicit Run. Existing file imports stay available independently.

The blue outline identifies the canvas selection region. Workbench point and area inspection use the same name and highlight the whole outline. Each resize handle is separately identifiable at its own position.

Ctrl, Cmd or Shift-click toggles a node or frame, including at its edges and corners. While the modifier is held, these targets show a pointer and give selection priority over resizing. The outline fits the combined bounds of the picked nodes and frames with 8 screen CSS pixels on every side. Until an edge or corner drag is committed, the selected objects are exactly those picked. Committing the drag makes the edited rectangle the selection range.

A confirmed marquee records candidate nodes, connections, and frames. Its contextual toolbar displays the three counts. Choosing a type selects its candidates, including when that type has zero hits. When both nodes and frames are present, Nodes + frames selects them together and excludes crossing connections. Drawing a new marquee replaces the previous range. While the pointer is down, the canvas shows the new range and highlights its matches. A fresh marquee starts with nodes and range handles. An empty marquee hides the toolbar.

Mixed picks offer All and the types actually picked. Switching types changes the active selection. All restores the surviving picks in that editing session. Gaps between picks do not add candidates. Frame content actions show the number of selected members and preserve previously selected nodes outside the frames. Frame movement remains independent of membership in the selection.

Selection Properties shows counts in the header and repeats them as section headings only when distinguishing object types. For one or more nodes or frames of the same kind, Arrange follows Size and any Position fields, before object actions. A selection containing both nodes and frames shares one Arrange section above their properties. Connections never participate in arrangement. A new selection starts at the top of the card. Edits to the same selection preserve the scroll position.

Selected nodes and frames share a solid accent outline of 1.5 screen CSS pixels, including summary and compact views. Draw the entire stroke outside the rounded boundary without changing the object's bounds. Document pages and editors follow the inside corners below the header. Mind map topics leave a gap between their colored stroke and the selection outline. The outer range has a thinner line and translucent fill. Fully enclosed frames use the same object outline while drawing, resizing or moving the marquee. The frame fill shows its assigned color. Mixed selections with frames keep the surrounding content readable.

When the selection includes a node, the first plain click or tap on another canvas object clears the selection. The next click can select that object or activate its controls. The first click cannot contribute to a double-click action. Selected objects, selection tools, modifier clicks and drag gestures keep their own interactions. The reader stays on its current subject.

Selection Properties and its type toolbar belong to the marquee editor. The toolbar sits above the card, right-aligned with 16px canvas insets at every viewport width. Panning and zooming preserve its screen position. Closing Selection Properties, dismissing the selection on another object, or opening another tool card collapses both marquee controls together. The retained rectangle keeps its solid border and translucent fill. Its whole surface is a click target, including the portions over nodes and connections. Clicking it resumes editing with the previous type and surviving candidates. While editing, clicking a selected member picks it individually. A single click on empty canvas outside the rectangle clears the region, object selection, and handles. Closing a replacement tool leaves the dock empty.

When a marquee selects one node or frame, drag the exposed tinted space, the node’s drag header, or the frame’s title. Buttons, editors, selectable text and partially covered objects keep their own interactions. A multi-selection can be dragged from its fill, including gaps between cards. In the default Nodes view, dragging or nudging the marquee translates its captured nodes and fully enclosed frames by the same distance, including empty frames. In the Frames view it translates the captured frames. Linked frames carry their contents once. Sizing and property edits use the active type. The rectangle follows the move. The current type and any open Selection Properties card stay active after release. With left-button panning enabled, dragging the fill pans the canvas.

When multiple nodes or frames are selected, pointer clicks on their node-header menu and delete actions do not bypass the selection controls. A click can select one node. The header, overflow menu, context menu and details all confirm deletion of that node and its incident connections. Selection Properties and Delete or Backspace use the explicit selection. All other nodes keep their positions and remaining connections.

**Delete branch** is a separate node context menu action available on nodes with outgoing conversation edges. It follows Continue conversation edges starting at the clicked node. Downstream nodes that still receive context from outside the branch, including through references, keep their downstream paths. Associations never carry context. The confirmation identifies the root, the total to delete and any shared nodes kept. A change to the reviewed scope cancels the operation. One undo restores the removed nodes and connections.

Drag anywhere along the marquee’s left or right edge to change the search area’s width, or along its top or bottom edge to change its height. All four corners change both dimensions. The opposite edge or corner stays in place. Each drag updates which nodes, connections, and frames the marquee selects. An empty marquee is adjustable in the same way. When the edges become too short for distinct targets, the corners take priority. The active target keeps the pointer until release. Even when the range shrinks to a point, the bottom-right corner retains a screen-space hit target for expanding it again.

Drag anywhere on a selected node’s or frame’s left or right edge to change its width, or on its top or bottom edge to change its height. A corner changes both dimensions. Left and top drags anchor the opposite edge and apply size limits before updating position. Where a selection boundary and a member’s resize targets overlap, the selection boundary takes priority and edits the range. Dragging one selected member’s edge in a marquee applies the same displacement to the selected objects and preserves the drawn rectangle. Each object respects its own size and aspect constraints.

Resize targets follow the contours and have no painted grips. A visible output port starts a connection on an ordinary or singly selected node. Double-clicking an output port extends an unsent conversation draft in the port's direction. On a running conversation, double-clicking an output port or dragging it to blank canvas opens the prompt queue below the node. When multiple nodes or frames are selected, member output ports do not accept pointer gestures; the selection's move and resize controls keep their own targets. The cursor follows the active target. Escape cancels a resize and undo reverses a complete drag in one step.

A bottom prompt queue aligns with the live node bottom and follows it during resize at a fixed canvas-space gap. The list, controls and connector disappear together when the last row leaves the queue. Undo can restore the row in place, and explicitly opening an empty queue starts a blank row.

Both a fitted multi-selection and an active marquee with selected nodes or frames have a spring-centered cross pad by the lower-right corner. Selection Properties also accepts exact dimensions. Hold the horizontal rail to change width or the vertical rail to change height. Pushing right widens the objects, left narrows them, down makes them taller, and up makes them shorter. A diagonal drag from the center can change both dimensions. A larger deflection changes size faster. Returning to center pauses resizing and releasing returns the thumb to center. The pad keeps each object's top-left corner and the drawn marquee in place. With keyboard focus on the pad, arrow keys follow the same directions and change size by 1 canvas pixel, or 10 with Shift.

File, Markdown and link cards accept any positive, finite width. Their working and overview views share the same width. Reversing an edge drag or the size pad changes the size immediately. Locked cards keep their aspect ratio and respect the minimum height. A gesture that leaves the geometry unchanged adds no undo entry.

Detail uses the current selection. One or more selected graph nodes can be locked to a level or returned to the global default together. A selection with no eligible nodes disables the command, including its entry in More. Clearing the selection restores the global command. Settings → Node display always addresses the global default.

Selection Properties is one inspector for nodes, connections, frames, and mixed selections. Object type determines its fields; quantity determines the edit scope and mixed-value state; click and marquee selection use the same inspector. The fixed title is followed by typed counts. Mixed selections expose labeled sections, each editing only its stated objects without changing the selected set. Shared values are shown directly; differing values remain distinct from empty values and untouched fields. Node and frame geometry saves on Enter or leaving the complete editing boundary, including closing the inspector; Tab between its fields does not save, and Escape cancels its pending draft. Invalid input preserves the current graph and remains available for correction. Frame names save on Enter or outside click. Connection purpose, routing, and annotations save immediately, with no Apply or Cancel controls and no preview overlay; Escape ends label editing without reverting saved changes. Geometry commits, individual connection choices, and each continuous annotation edit are undoable steps. Single connections may additionally expose endpoint navigation. Frame selection does not select its contents; content selection, linked movement, fitting boundaries, and frame-only deletion remain explicit operations. Closing the inspector preserves selection; unrelated content drafts keep their existing behavior. Property fields and content-generating or destructive actions occupy separate groups. The independently pinned reading subject is not the selection's implicit edit target.

Classify an entry before choosing its visibility or emphasis. The same accent vocabulary can support different roles, but an open surface, an effective setting, a selection scope, and an executable action are separate states.

| Entry role | Examples | Visibility and feedback |
| --- | --- | --- |
| Card trigger | Layout, canvas chat, search, navigation, More, project, model | Expanded feedback and `aria-expanded` follow the surface actually displayed. Closing or replacing it clears expanded feedback, including while hovered; current project/model values remain visible. Activating an already open toggle closes its card. |
| Persistent setting | Detail level | The value remains effective after its card closes. Use the current value or a light marker for that state; Detail uses its accent dot for a non-default value. The trigger's expanded fill still ends with the card. |
| Selection context | Object types within a confirmed marquee or a mixed selection | Use `aria-pressed` for the active choice. Mixed picks offer their original types and All. A marquee keeps zero-count types available when another type has candidates. Leaving marquee editing hides its switch until the user clicks the retained region again. |
| Direct action | Undo, redo | Show availability, focus, and press feedback. A completed action does not acquire a persistent expanded state. |

At the same available width, opening, closing, or replacing a card preserves top-toolbar order, grouping, dimensions, and button positions. Feedback stays on the relevant trigger; do not recolor or replace the whole toolbar. Card bodies, search, previews, and apply/cancel actions remain outside its row. Temporarily unavailable actions retain their place with disabled feedback and an accessible reason. Contextual controls appear because their task context exists, not merely because another card is open or closed; their appearance must not shift the top toolbar.

The left/right toolbar cards, Selection Properties, Layout, and canvas chat share one active slot. Replacement closes the previous card; it is not a hidden stack. For example, Layout → More → close More leaves the slot empty. Only an explicit reopening action restores a card and its retained session draft. Replacement preserves canvas selection and settles local short-field and geometry edits according to their outside-save rules; it never submits other configuration or sends content. Opening Settings closes the active card. Closing the modal leaves the slot empty and returns keyboard focus to its opener, or to the Settings gear if the opener is no longer available. The independent node reading panel remains behind the backdrop. Drafts, invalidated previews, sensitive fields, and layered Escape behavior follow the [interaction contract](docs/reference/interaction-contract.md); visual unification does not make temporary menus and working panels share the same outside-click behavior.

An explicit canvas selection opens Selection Properties in that slot, including a completed marquee with hits in the active type or selecting the same object again. If only another type was hit, the type choices appear immediately so the user can select it and open its properties. A marquee with zero hits in every type leaves an applicable tool such as Layout open. Locating a result within a work panel keeps that panel open.

Responsive overflow is a separate transition: changing available width may shorten labels or move entries into More, but does not itself close an active tool card or discard its draft. Keyboard exit returns to the available trigger, or More when the trigger is collected there. Check visibility transitions in the actual application using the [acceptance sequences](docs/reference/design-acceptance.md#toolbar-card-visibility); a token snapshot or static specimen cannot establish these behaviors.

## Canvas alignment guides

The development canvas implements temporary smart guides and snapping during geometry gestures. The [canvas alignment guide specification](docs/reference/canvas-alignment-guides.md) records implementation, acceptance, and the planned persistent reference lines.

Smart alignment guides belong to an active geometry gesture. Starting a move or object resize and then holding Ctrl on Windows/Linux or Cmd on macOS shows valid alignment relationships and applies snapping. Modifier-assisted selection at pointerdown retains its current priority. During an owned geometry gesture, modifier changes do not reinterpret the selection or replace the active cursor. Releasing the assist key clears transient guides and continues from the presented geometry; the original gesture cancellation baseline remains intact.

Group movement uses the actual moving objects' bounds, including carried frame members, without the selection outline's screen-space padding. Resizing a selected member uses that member as the snapping source and passes the same corrected input to all resize members, each with its own size and aspect constraints. Resizing the selection range remains a selection operation. Equal-width and equal-height feedback uses dimension marks, distinct from collinear edge guides. Fixed opposite edges, live content limits, and valid geometry take precedence over snapping.

The planned persistent horizontal and vertical reference lines will be separate canvas document objects. The specification covers their creation, selection, position, visibility, locking, and storage.

Guide strokes, labels, and hit areas use screen-space dimensions and existing theme and type roles. Drawing layers do not intercept object edges, ports, editors, or selection-range handles. Position fields follow the short-geometry editing contract, and each completed geometry operation remains one undo step. The linked specification owns numerical parameters, mode transitions, source research, data-path coverage, implementation batches, and pending acceptance cases.

## Elevation & Depth

Canvas nodes and content cards have no shadow. Borders, selection outlines, and surface tones provide hierarchy. Overlay elevation uses the shared shadow vocabulary: small for the minimap, medium for tooltips, and large for menus. The two reading columns use the shared line color along the canvas edge. Exact shadow and motion values live in the sidecar.

The minimap has one light shadow, clipped corners, a block-level SVG, a thin viewport boundary, and a lightly tinted outside mask. Its hover enlargement grows from the bottom-right corner; node hover changes border appearance without moving the graph.

Full-detail conversation cards and the focus panel separate the question and answer with one low-contrast hairline, without a visible handle or enclosing focus frame. Hover gives a quiet neutral cue; keyboard focus and dragging slightly emphasize the line. Each side scrolls independently and never grows beyond the height of its displayed content and actions. Unused space goes to the other pane instead of becoming blank question or answer space. The preferred question share starts at (35%) and is shared and persisted per node; content ceilings take precedence over that preference. The line has an invisible (12px) hit area, arrow-key adjustments (2 percentage points, or 10 with Shift), content-bounded Home/End limits, and double-click reset. Dragging starts from the actual displayed allocation and keeps total reading height stable. When both sides fit completely, the line remains a separator without a misleading resize cursor or keyboard stop. Escape and pointer cancellation discard the active drag; completed changes support undo even while an answer streams. Natural-height canvas cards use at most (420px) for reading and tighten to the sum of shorter content. Empty question nodes retain their original input layout without a divider.

The first line of the answer pane shows the selected version’s recorded generation time when available. Align it with the answer text and use the muted control type role. A trailing chevron opens the recorded work for that answer. A time with no recorded details is plain text.

Live node answers use the same Markdown semantics as completed answers. Give the shared renderer the full accumulated source and let the answer pane bound the visible area. Streaming diagrams use a generation-status placeholder; completed canvas cards retain their existing reading placeholder, while the panel can draw the diagram. Live text follows its own pane until the reader scrolls upward, and returns to following only at the actual tail. The [answer rendering contract](docs/reference/answer-rendering.md) defines source ownership, versioned references, surface policies and verification.

On the canvas, scrolling question or answer text keeps the editing actions and response footer in place. In material cards, the right-hand scrollbar belongs to Markdown node text, web snapshot text, file preview, or document pages. Keep the node name, source and file information, document tools, and editing actions outside that viewport.

The focus panel's outer shell touches the top and bottom canvas edges, even for short content. The header and the entire content frame beneath it remain fixed and never scroll. Metadata and status precede the question/answer panes; token estimates, attachments, and recall stay docked at the bottom of the content frame, outside the answer pane. Conversation details have no dedicated context-node list or source-ordering section; multi-source inspection and ordering remain in the canvas node’s Context entry. The metadata/status region and the inspection region each occupy at most (30%) of the available body height and scroll locally when their content exceeds that limit. The middle conversation region fills the space between metadata and the bottom-docked inspection region. Within it, the question and answer panes tighten to their content, with no minimum height that overrides the available space. Any remaining background sits between the answer and the inspection region. Question and answer panes use native scrolling with contained overscroll: movement stops at the current pane's boundary and never transfers into another region, the fixed content frame, or the canvas. Metadata and inspection use the same containment rule. A node without an answer has one locally scrollable reading region and no divider. Nested content remains inside its owning region; repeated boundary input does not accumulate a backlog that delays reversing direction. Horizontal code scrolling and modified wheel gestures retain native behavior. During generation, upward wheel intent pauses live-tail following immediately; only returning to the actual tail resumes it. At narrow widths and short viewport heights, each region's own scrolling keeps its editors and action buttons reachable without moving the outer frame.

Vertical expansion of a settled full-detail conversation stops at the sum of its question, answer, actions, divider, and surrounding sections. The preferred split ratio does not multiply that maximum. It follows actual content and wrapping, and applies to handles, keyboard resizing, multi-selection, and numeric height edits. Width changes measure the proposed wrapping before limiting height. Existing oversized saved cards are normalized to the same ceiling, including stored geometry, so selection bounds and ports agree with the visible card. Folded details keep their disclosure behavior. Live streams, active editors, and unmounted overview content do not infer a complete-reading maximum from truncated or unavailable text.

Double-clicking the bottom edge of an individual working card and the size action in Selection Properties share the same toggle. Fitting releases the ratio lock so the card can follow its displayed content at the current width. The action changes to Restore height. Either entry restores the previous automatic or fixed height and lock, retaining later width and content changes. A mixed selection fits all selected nodes before offering to restore their individual heights. A manual height adjustment, the 1.618∶1 button or a new lock ends fitting.

## Shapes

Use the semantic radius hierarchy from the frontmatter. Appearance changes never change geometry. A node has one continuous rounded outline; type colors also appear in its header control.

Conversation, material and template cards use the bounded canvas radius described in Component layout and canvas zoom. Headers and summary ends follow the inside of the shell border. User bubbles use the (8px) content radius with a (4px) lower-right tag corner; assistant answers have no bubble border or background. Code blocks, question editors, and composers use the (8px) content radius, and metadata actions use the (6px) control radius. Conversation metadata fields sit directly in their full-width section with no nested rounded editor. Send controls are circular. The two docked reading surfaces have square corners.

The start node deliberately strengthens its own left border (3px at working scale). This is part of the card boundary and shares its corners, not an independent stripe. Map and compact modes compensate that edge for zoom. Ports sit on the card boundary with larger invisible hit targets. Drag previews use dashes. Continuations have one arrow on a solid line and references have one on a dashed line. Two-way connections use a solid line without arrows. Visual associations use a dotted line without arrows. Library previews and offline exports follow the same conventions.

Working ports measure (12px) and overview ports (16px) in canvas coordinates. Resizing uses a continuous 10-screen-pixel band along each edge. The four corners accept diagonal drags. The same edge semantics apply to conversation cards, material cards, runnable steps and frames. Keyboard focus identifies the active edge.

On a short overview, preserve a horizontal resize target on the straight side between the corner and the port. Corners extend at most 16% of the card height into the side. The invisible expansion of a side port is capped vertically at 20% of the shorter dimension. The visible port, reading button and ruler ticks retain their own actions. Center the right band on the contour beside a ruler, preserving the inset reserved for a document scrollbar. When the border and tick share a screen pixel, keep the inner half of the band accessible beside the reading button. During a drag the painted shell, ruler, wire endpoints and selection properties follow the same preview before paint.

The overview ruler uses one vertical track centered 18 canvas units beyond the node’s right border. Each tick is 20 canvas units long and extends equally on both sides of the track. Chapter and section ticks are 1 canvas unit thick. The track is 2 canvas units wide. Ticks that jump to a saved highlight match the stroke of a selected continuation edge. At 100% zoom they are 2.5 screen pixels thick, with a 0.8-pixel minimum at 32% zoom and below. Nearby ticks share the same axis in reading order. A connection starts at the right tip of its tick. Each tick has a pointer target of at least 16 × 14 screen pixels. Center it vertically and grow extra width outward from the tick’s left tip to keep the node border free. The canvas, exported graph and dimension samples use the shared ruler geometry.

Chapter ticks use blue and sections use the theme’s muted blue-gray ink. Saved highlights use deep gold on light paper and the existing amber trace color on dark paper. The neutral track blends the canvas border and surface colors. Purple identifies selection and keyboard focus. Track and marker colors have separate roles, as in the [VS Code overview ruler](https://code.visualstudio.com/api/references/theme-color#overview-ruler).

The light gold is a darker shade of [Carbon’s Yellow 60](https://www.carbondesignsystem.com/building-blocks/core/patterns/status-indicators) so it stays legible where grid lines overlap. Each actionable tick has at least 3:1 contrast against plain paper, the grid and the track it crosses. [WCAG non-text contrast](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html)

The shallowest Markdown heading level in each source marks a chapter. Deeper headings mark sections. Clicking a heading tick locates that heading. Dragging it to a question adds the heading, its body and its subsections to the question’s context, ending at the next heading of equal or higher rank.

Wiring and resizing keep separate pointer targets. Arrow keys adjust a focused edge by one canvas unit, or ten with Shift. Escape or pointer cancellation restores the starting geometry. The inside of the node keeps its editing, scrolling and connection interactions.

Reduced representations use their natural height until the user explicitly changes their height at that level.

One-way connections use a fixed canvas arrowhead size independent of stroke thickness, reducing it only for very short routes. Arrowheads sit on their own route before the receiving port, follow the local tangent, and stagger at shared entrances so the port does not cover the direction. Selected and highlighted connections use a restrained (2.5px) canvas-space stroke. Ordinary strokes follow canvas zoom down to 0.32, then retain that thin screen-space width at smaller scales. [Mind map branches](#mind-map-topics) follow their topics' stroke curve. All connections keep separate pointer targets. Edge routes and node positions remain independent of these visual sizes.

Edge annotations stay centered on their routes. Their control text, padding, and border shrink together with the canvas below 100% zoom and retain their working size above it. The visible label button receives clicks within its displayed bounds.

## Cursor registration

`runtime/design-system/cursors.css` defines the application's cursor roles, native control defaults, and state selectors. The app, desktop status pages, authorization page and offline viewer load the same stylesheet. Imported documents keep their authored interactions inside the reader.

For a custom control, put a registered `data-cursor` role on the element that receives the gesture, or bind its existing selector in the registry. Select the role from the current capability, including read-only, disabled and active-drag states. The floating dialog title, for example, switches from `draggable` to `dragging` while its close button keeps the native button rule. Run `npm run cursor:check` for source diagnostics and `npm run test:cursor-gate` to exercise a missing registration through the build and development server.

## Components

Each inspector name should identify a visible object on its own. Define the intended bounds before registering the name, source and example. Picking the border or header whitespace of the Agent model settings panel highlights the entire panel. Picking its effort slider highlights the input. When moving from the slider to its parent panel, the title, outline, measurements, styles and source should follow the same element. Check whether the name distinguishes that object from its neighbors in both directions using the [object naming acceptance procedure](docs/reference/design-acceptance.md#对象命名与点选).

Root the inspection hierarchy at the current page. The same containment rule serves point picking, area selection and direct-child navigation across the canvas. Every selected object has one direct parent, and selecting it again from that parent returns to the same instance. A node belongs to the unique innermost enclosing canvas frame. Where overlapping frames leave ownership ambiguous, the canvas owns the node. Each connection owns its visible route, direction arrow, label and merge-order marker. Ports belong to their node. Toolbars own their groups and controls. Treat decorative artwork, padding and layout wrappers as parts of their nearest identifiable object. Continue into same-origin embedded documents and retain the embedding surface for restricted documents.

Page-level overlays belong to the page and nested overlays to their containing overlay. Each source or model menu opened on a canvas node belongs directly to that node, including the part drawn beyond the node’s border. A menu opened in the focus panel belongs to that panel. List a related opener through its control relationship with the panel. Keep the full object name available when its local role is sufficient inside the tree. Selecting a parent or child moves the outline and details to its own bounds.

Use the same icon for a function wherever it appears, including compact controls and overflow menus. The model picker uses a chip, API sources use a cable, and agent sources use a terminal. A landscape marks image input support and a lightning bolt marks Fast mode. These marks can appear together because they describe different properties. Model icons are defined in `src/lib/ui-icons.ts`.

The palette and search results use the node identities in `src/lib/content-icons.ts`. A file page represents a file node, a paperclip attaches a file to a question, and a file's format can supply a more specific icon. For inline disclosures, point the chevron right when collapsed and down when expanded.

- **Actions and navigation:** Filled primary and destructive actions retain white text in both themes. Use the dedicated approval pair for authorization. Secondary controls use a fine border and wash hover. The embedded view switch shares the project control's height. Its active segment uses ink and card colors. Keyboard focus uses an accent outline.
- **Pointer semantics:** Grab appears only on an enabled drag target; grabbing follows an active drag. Click actions use pointer, prose and inputs use text, inert card padding uses default, drawing a new marquee uses crosshair, and the retained marquee uses pointer across its border and fill. Material scrollers, page gaps, and noninteractive images must not inherit a text cursor; PDF text cursors belong to selectable glyphs, while document editors own their editable surface. Node handles follow actual drag availability, including read-only and preview states. Header controls must opt out of dragging; resize and connection targets keep their dedicated cursors. See the [interaction contract](docs/reference/interaction-contract.md).
- **Layout inspector:** Follow the More and Selection Properties cards. Use the shared canvas-tool-panel shell, 16px horizontal and 12px vertical content padding, 12px group gaps, and 6px label-to-control spacing. Titles use the shared 16px/24px semibold title role; field labels use 14px medium text. Segmented choices match More's appearance controls: one 6px-radius outer border, internal dividing lines, 14px text, 6px vertical padding, and no padded track or separate rounded tiles. Selected options use accent at 10% opacity with accent text and 500 weight. Cancel and Preview use the shared plain 32px-minimum actions; Apply uses the shared filled action style. The footer uses 8px padding and 4px gaps. Appearance does not change draft, preview, apply, or dismissal behavior.
- **Question entry:** Answered cards and their reading panels contain no follow-up field, send toolbar, or composer settings. Continue by dragging a connection into an empty question node. The new node owns its input and explicit send action. Ordinary text selection has no question action; the highlighter remains an explicit reading tool. Existing generic composers elsewhere retain their wash surface and control vocabulary.
- **First question:** One conversation-composer surface contains the textarea and a bottom action row, with (12px) padding and (8px) internal spacing. Search switches sit on the left and a circular (32px) send button on the right; all use (16px) icons. The send button follows the same submission path as Enter and is disabled for an empty draft. Only the container draws the active input boundary. Soft wraps and explicit line breaks expand the canvas question editor downward at the node’s current width. The textarea grows to (400px) at the card’s reading scale, then scrolls above the action row. Shortening the draft releases the extra height. A manually sized card uses its saved height as a floor during drafting.
- **Tags:** Small rounded provenance labels carry concise metadata. Text remains the primary means of identification.
- **Conversation nodes:** A fine continuous border, type-colored header control, stable connection ports, and an accent selection outline. Start nodes additionally retain their own left-border identity. The question is a right-aligned blue message and the answer is continuous text on the card surface. Full-detail cards reserve a footer for answer actions and version navigation. The question and answer scroll above it, and citations stay with the answer. The automatic reading height budget includes the footer. The status/action header remains the drag target, while editing controls and readable content retain their own interaction boundaries.
- **Node name and summary:** Complete cards show a disclosure in their own full-width section until editing begins. Reduced-detail cards display the saved name and summary directly; a click enters the same editor. The title and summary sit directly in that section, with AI fill at the lower left and cancel/save at the lower right. AI results fill the draft; explicit Save commits both fields. The canvas and focus panel share the same session drafts, including cleared values. On a complete card, opening the editor preserves the visible and saved node dimensions; when space is limited the editor scrolls within the card. Editing a reduced-detail card may first open its complete view.
- **Highlights:** Full conversation cards and reading panels place a separate collapsible highlights section after name and summary. Its header keeps the highlighter available even when the list is empty or folded; folding only changes visibility. Expanded content shows complete passages, deletion, and downstream highlight modes within a bounded scroll area. The answer keeps its inline marks without duplicate excerpt chips. Regenerate, copy response, and edit response stay below the answer with explicit hover labels.
- **Markdown nodes:** Warm paper distinguishes text material from a generated answer. An explicit material label, readable body spacing, and the same warm surface persist through reduced-detail modes.
- **Files:** A cool bordered surface contains file rows. Derive each icon category and visible extension from its actual filename; show the filename and available actual byte size. Tables, notebooks/code, images, and other documents use their corresponding identities. Existing image/PDF previews use source assets.
- **Overview names:** Start, Markdown, and file variants carry identity across all three tiers. Reduce generic icon and preview detail before sacrificing the name; compact files retain one extension, larger overviews up to three.
- **Focus panel:** The header identifies the reading node and exposes compact actions. The name-and-summary editor precedes the user question; the assistant answer follows on the continuous neutral surface. Token estimates, attachments, and recall follow the conversation with restrained dividers. Context-node lists and source ordering belong to the separate canvas context-source entry, not to conversation details. The reading surface fills the remaining height without a follow-up footer. Active tasks expose Stop in the header and a temporary instruction editor through More; completed tasks have neither. Avoid repeated raised card shells inside it.
- **Connections:** Automatic mode provides four possible edge sites sharing input/output roles; show used sites and the natural output, revealing candidates on hover or connection drag. Side ports follow the title baseline on ordinary cards and the side center on topics. Automatic routing compares independent entry and exit sides by the usable path, including its length, turns and tight bends. Mind map direction is a preference. Fixed inputs and ruler marks remain pinned. Clicking a line opens a 340px right editing card whose height follows its content; it moves to the bottom on narrow screens. Continuation carries upstream context. A single-node reference carries only the source node’s own content. Two-way connections supply each end with the other node and its upstream context. Each end has its own input order. Mind map branches always use two-way context while retaining a single parent for layout, folding and movement. An association uses a dotted line without an arrowhead to mark a relationship on the canvas and contributes no context. There is no upstream preview or scope selector. Two illustrated routing choices offer curved and elbow paths, with no reset-to-layout action; annotations stay collapsed until needed. With a clear corridor, aligned facing ports remain straight. A shallow offset gives a gentle bend even at full curvature. Reserve room between straight ends and distribute turning across the whole curve. Curved obstacle detours retain continuous tangents, independently of rounded orthogonal routing. Shared exits and entrances retain stable ordering and separate only where geometry requires it. The routing contract and implementation references live in [edge-routing.md](docs/reference/edge-routing.md). Route and annotation changes do not change context content, and no floating action bar obscures the line.
- **Connection defaults.** Frames have no ports. Ordinary drags between distinct cards create a single-node reference. A material target or a mind map topic at either end defaults to a visual association. Two topics create a two-way hierarchy branch. An incoming wire to a material only supplies context to a downstream reader. It never changes the material or authorizes an edit. Chapter and highlight ticks wired to a material or a topic retain their range independently of the displayed port. They can switch between association and an excerpt reference. Missing selections contribute nothing.
- **Fixed input layouts:** Settings → Node display contains the persistent Fixed input area preference. A side source rail, top intake band, or detached source dock gives each ordinary conversation node a dedicated input region and one fixed receiving port. Input labels, icons, and controls use the conversation scale in full detail and the overview scale in reduced detail. All upstream edges share that port; source rows are descriptive entries, never additional sockets. A separate output extends the conversation. Side rail and dock use left input/right output; top band uses top input/bottom output. The dock stays within the node's overall footprint. Material cards expose both an input and an output. Changing this preference does not rewrite graph geometry, edge purpose, or undo history.
- **Files in input regions:** Direct material links, local attachments, and inherited files retain distinct identities and actions. Disconnecting a material removes only the chosen edge; it preserves the file node and its other consumers. Removing a local attachment affects that node's copy, while inherited files expose inclusion/exclusion controls. Source changes may mark an existing answer as out of date where a recorded baseline exists, but never silently regenerate or rewrite the answer. Hiding file entries in the display preference changes visibility only.

## Editing and dismissal

### Text editors

Choose the writing surface from the content and its reading context. Native fields opt in through `data-editor` in [editors.css](src/design-system/editors.css). The editing session, refs and keyboard handlers stay with the feature that owns the draft.

| Writing surface | Product entries | Presentation |
| --- | --- | --- |
| Short field (`field`) | Names in menus, properties and the canvas library, edge labels, search terms, URLs, model settings, credentials and topic titles | Control type and a compact control boundary. A node title keeps its title role and weight. |
| Body field (`body`) | Node summaries, attachment extraction and comments, memories, approval answers and export captions | Body type, a content corner and an inset writing area. Rows, available height and vertical resizing follow the task. |
| In-place text (`prose`) | Markdown materials, Markdown answers and titles edited directly on the canvas | Use the reading column, background and text origin. Markdown keeps a transparent writing surface through hover and focus. Canvas titles retain their display type and inset focus outline. |
| Compound control (`embedded`) | Reader questions, search with an icon or action, names or dimensions with a suffix | The surrounding `data-editor-frame="composer"` or `"field"` owns the fill, padding and focus border. Text inherits the frame’s type. An existing search tool card can supply its own outer boundary. A send action with a separate hit target can sit alongside a body field. |
| Formatted document or source | DOCX, XLSX, PPTX, runnable source, original PDF/HTML and document previews | Preserve the engine’s page geometry, authored typography, selection and history. Source keeps a monospaced face, whitespace and scrolling. Editable links, annotations and extracted text use the appropriate field above. |

Native number steppers for page, scale and table settings keep their numeric controls and limits. File pickers, color pickers, checkboxes and sliders follow their own control recipes. Read-only document and Markdown views continue to render their content using the registered reading surface.

| Document editing boundary | Entries | Visible feedback |
| --- | --- | --- |
| `data-editor-border="line"` on a body field | Extracted image text on the canvas. File content, model-readable text and image descriptions in question attachments. Python scripts, Notebook cells and CLI commands on the canvas. Memory preferences, identity and individual project dossier sections. | A single neutral 1px line surrounds the editable value. Hover and focus strengthen that line in place. Source editors keep their monospaced type and indentation. |
| `data-editor-border="none"` | Markdown answers in the node and its details. Markdown materials on the canvas and in the reader. | Show the caret and text selection in the reading column. The viewport adds no frame on focus. |
| `data-type-surface="native-document"` | DOCX, XLSX and PPTX in a file node or the reader. | The same editor handles both locations. It draws its own caret, selection, formatting tools and focus indicators. File actions and connection errors remain in the application shell. |

In system forced-colors mode the outlined field uses the system highlight on its existing border. In-place Markdown uses the system text caret and selection colors. PDF annotations on the canvas and in the reader follow the existing annotation controls.

The landing page keeps its original padded question composer. Ordinary questions use the canvas first-question composer in all four entry points. On the canvas and in node details, the text, attachments and action row share a single focus border. Both first questions and revisions offer API and Agent source and model selection. The node and its details use the same toolbar layout at the same available width. The tools, source, model and send controls share one row down to the minimum details width. A revision keeps the selection with its draft until “Submit & generate”. A neutral circular × sits immediately to the left of Send in the footer during revision. Both use the same control-size target and a 16px icon. Hover and keyboard focus on × show “Cancel edit”. Activating × or dismissing the revision with Escape returns focus to that surface’s Edit question button.

Writable fields use the theme’s ink, line, caret and selection colors. Hover strengthens the boundary. Focus changes the border color on framed fields and leaves the inner control transparent in compound fields. A read-only field can still receive focus for selection and copying. Disabled controls use a subdued fill and native disabled semantics. Edited text keeps the reading surface’s type scale, including the canvas reading curve and the panel’s interface density.

Group local commit and discard buttons in `.editor-actions` and use `data-editor-action="save"` or `"cancel"` for their visual roles. Use `.editor-hint` for draft and shortcut hints and `.editor-error` for errors, with the existing accessible descriptions and announcements. The host positions these actions beside the field or in a reachable footer. Sending, generation and document commands retain their own labels, states and explicit triggers.

The editor specimen at `/design-system.html` switches between the four native recipes and their editable, read-only and disabled states. [Editor acceptance](docs/reference/design-acceptance.md#跨场景文本编辑器) covers the same content in the live canvas and reader.

### Editing sessions

Multi-source conversation headers expose a light **Context · N sources / 上下文 · N 路** entry. It opens a nearby temporary source card without changing the canvas selection or reading subject. Ordinary wires carry no permanent order numbers. While inspecting, structural order numbers sit beside their own routes; hovering or focusing a source traces its edge and endpoints. The source card lists incoming conversation blocks in order and separates references from that ordering. Reordering is explicit and reversible; closing the card clears inspection only. Used ports remain visible but quiet at rest and gain emphasis during hover, keyboard focus, wiring, or source tracing. Port sides remain geometric, never semantic.

Object actions use one semantic vocabulary across cards, menus, and reading surfaces. Creating another canvas object is **Duplicate / 创建副本** (`Files`). Question and response copy buttons show only the `Copy` icon, briefly switching to `Check` on success. Their tooltips and accessible names identify the message being copied. Other clipboard actions name their content, such as **Copy context / 复制上下文** or **Copy link / 复制链接** (`ClipboardCopy`). File actions use **Export (.extension) / 导出 (.扩展名)** (`FileDown`), with an object name when the scope needs it. Selection exports include selected content nodes; context-chain exports retain their distinct scope. Frame actions explicitly distinguish frame-only copies, copies with contents, and deleting frames while keeping contents. Do not invent missing actions to complete a three-button set.

Compact card actions use the scope already stated by their card or section: **Duplicate / Export / Delete** (**创建副本 / 导出 / 删除**). Fixed export formats belong in the supplemental tooltip or accessible name; export menus with multiple outputs still identify the format or target. Frame actions retain the visible **仅分区 / 含内容** distinction, and **仅删除分区** states the restricted deletion scope; its confirmation still explains that contents remain. Shorten redundant wording before changing spacing, and keep the control text size and hit area. At the standard tool-card width, the three object actions share one row in both languages.

Deleting an object uses `Trash2`, never the close icon. Text delete actions use the shared danger color; icon-only delete actions stay muted until hover or keyboard focus. Their `object-action-danger` feedback uses theme tokens, not hard-coded red palettes. Accessible names identify the target (node, response version, highlight, provider, or canvas). Removing an attachment, reference, or scan-folder configuration remains **Remove / 移除** because it does not delete its source object. Sizes and placement follow the owning surface; long labels wrap instead of shrinking. Keep existing handlers, confirmation flows, drafts, and undo semantics. See the [card action inventory](docs/reference/design-acceptance.md#card-action-inventory) for scope and checks.

Short, reversible names commit on outside click or focus leaving the complete editor. Content editors suspend with a session draft; explicit save commits, Escape cancels. Sending, generation, authorization, deletion, and configuration submission require an explicit action. Escape dismisses only the topmost layer. Pointer dismissal never steals the next target's focus. Persistent work panels remain available beside the canvas.

Use the shared dismiss-layer and inline-edit hooks. Preserve empty drafts, protect IME composition, keep editor buttons inside the same boundary, and manage modal focus. The scenario matrix, implementation contract, and acceptance checks live in [interaction-contract.md](docs/reference/interaction-contract.md).

### Hover and focus hints

Every icon-only command shows its action name on pointer hover and keyboard focus, including **Close**, **More**, **Zoom in**, and **Zoom out**. Give an ordinary icon button a localized `aria-label`. The shared tooltip reuses that name. Focus stays on the button, and the accessibility tree exposes the name once. A visible text label stands on its own. Add a short hint when it contributes a working shortcut, a scope, or a state that the label omits.

Chinese action labels use a verb and its object. State consequential changes in a separate sentence where the user can review them before acting. See [Chinese wording and product examples](docs/reference/tooltip-audit.md#chinese-tooltip-copy).

Put `data-tooltip` on the control that owns the information. Use `data-tooltip-icon-only` for an icon’s short visual name and `data-tooltip-overflow` for a clipped filename, path, or other name. When both apply, a toolbar button collapsed to an icon shows its accessible action name. A clipped caption shows its full text. A citation can preview the source title and domain. A highlighter can open an interactive color palette. Give a control with its own disclosure `data-tooltip=""` when a second hint would overlap it. The node token breakdown opens on activation. Show authorization scope and significant consequences, such as replacing previously extracted text, beside the action or in its confirmation before execution.

The shared hint uses the control text role, neutral card and line colors, and the control radius. By default, moving the pointer onto it keeps it readable. Chapter and section marks on the overview ruler use `data-tooltip-trigger-only` so the hint clears as soon as the pointer leaves its mark, even when crossing the hint to reach a neighboring mark.

Every shared hint follows the user's input. Pointer hover and keyboard navigation can show it. A click, automatic dialog focus, and focus restoration after closing a layer or returning from another window keep the intended control focused without requesting a hint. Once the pointer moves outside the trigger and its allowed hint area, dismiss the hint even if the control still has focus. Panning or zooming cancels visible and pending hints on moving canvas objects. Fixed controls keep their own hints. Escape clears the hint and follows the active editor or layer’s existing dismissal rules. Preserve existing canvas gestures and use the shared surface for all application hints. See the [product examples](docs/reference/tooltip-audit.md) and [hover and focus checks](docs/reference/design-acceptance.md#hover-and-focus-hints).

## Do's and Don'ts

### Do

- Do use the semantic radius tokens and a continuous card outline.
- Do preserve context-arrow order and each conversation chain's row or column alignment in automatic layout; manual alignment and distribution follow the explicit selection.
- Do keep top-left project and session controls aligned at the same height.
- Do retain node names and file extensions when reducing visual detail.
- Do use actual filenames, extensions, and available file sizes.
- Do verify light and dark appearances without changing component geometry.

### Don't

- Don't replace coherent rounded corners with an all-square interface.
- Don't add a detached decorative stripe that breaks a card's outline.
- Don't translate nodes on hover or clip their external connection ports.
- Don't add stacked shadows to the minimap or turn its viewport mask into a dark slab.
- Don't nest raised cards throughout the focus panel's reading area.
- Don't invent file metadata, previews, or promotional third-party UI copy.

Source of truth: `src/index.css`, `src/components/NodeOverview.css`, `src/components/ConversationSurface.css`, `src/components/NodeTokenUsage.css`, `src/components/focus-panel/FocusPanel.css`, and the corresponding node, metadata editor, token usage, tooltip, project switcher, focus panel, and minimap components. Update this snapshot and its sidecar together when those definitions change. Sidecar tonal ramps are preview aids, not additional application tokens.

