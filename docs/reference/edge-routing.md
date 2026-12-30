# Edge routing contract and references

Connections choose suitable ports, preserve their endpoint directions, and remain
readable as nodes move. The default style leaves each port along a real straight
segment before joining the curved or rounded route. Facing, aligned ports remain
straight; curved mode does not add a decorative bow to an aligned connection.

This contract covers the editor, connection previews, and offline HTML reader.

On the canvas, references from one stacked ruler mark to the same destination share one path, hit area and arrow. Select and delete them together. Each passage keeps its original source handle, context rules and editable prompt. Recompute the group when the ruler layout changes. Separate marks or destinations keep their own paths.
It does not change continuation/single-node-reference semantics, the connection
editor's commit behavior, or the order of nodes in a conversation chain. Routing
preferences change the view; they do not rewrite the model's context inputs.

This document records the implementation decision and acceptance criteria. It
does not claim that every obstacle, shared-port, or browser case has passed final
verification.

## Decision: preserve the canvas, replace the incomplete geometry contract

The 2026-12-08 review retains React Flow and the existing local obstacle router.
The project uses `@xyflow/react` 12.10.0 and calls `getBezierPath()` from the
framework-independent `@xyflow/system` 0.0.74 package for natural curves. Its
[official API](https://reactflow.dev/api-reference/utils/get-bezier-path) accepts
endpoint coordinates and handle sides, returning an SVG path and label position.
This is the maintained upstream geometry primitive; the local router owns port
selection, straight leads, obstacle checks, and detours.

The previous implementation had two separate gaps:

- Automatic anchoring compared only horizontal opposing ports and vertical
  opposing ports. A bottom-to-left connection was absent from the candidates,
  even when it was shorter and had a clear route.
- `PORT_LEAD` constrained search guide points, but the curve connector could
  remove those points. A perpendicular Bézier tangent at the port did not create
  a straight segment of measurable length.

The local implementation already has a rectilinear visibility search, endpoint
direction constraints, turn costs, local obstacle expansion, free-corridor
detours, and collision checks on the interpolated curves. Replacing the canvas
framework would not fix either missing contract by itself. Adding a second
framework or a WebAssembly router would also require reconciling editor state,
preview behavior, offline exports, and existing settings. This change therefore
keeps the routing backend and makes its inputs and drawing guarantees explicit.

## Three separate stages

### 1. Resolve candidate endpoints

Use displayed node bounds and actual port positions, including the side ports'
offset near the heading. Source and target sides are independent candidates;
automatic selection must allow mixed pairs such as bottom-to-left, not only
right-to-left and bottom-to-top.

Compare the cost of feasible routes for the candidate pairs, including departure
and arrival directions and obstacles. Endpoint distance alone is a lower bound,
not proof that a route is short or even usable. A cheap distance bound can prune
candidates before routing them. Layout preference and stable previous choices
may break close ties; they must not hide a clearly better feasible connection.

Mind map branches use the same search. Their horizontal preference breaks close
ties, while stacked and diagonal topics can use top, bottom or mixed pairs.
Shared port order follows the center of a topic's side and the heading of an
ordinary card. Reconsider the geometry when text wrapping changes a topic's
measured size. During a drag retain the attached sides and update their tips.
On release compare the routes again, sharing the measured card list across the
canvas. These display choices leave saved handles and branch parentage intact.

Topic creation and association previews keep the departure side stable as the
pointer moves. Reuse the parent for a sibling preview. The chosen point in a
preview does not persist as a routing override. After release, compare actual
geometry with the usual fixed-input and excerpt constraints. Only an explicit
structural action or a title drop on a valid topic may change the parent.

Reject paths that intersect a participating card before ranking them. Score
the remaining paths by length, accumulated absolute turn, tightest bend and
the layout and switching preferences. A right-angle turn adds six canvas
units. A curved radius below 24 units adds the shortfall once per route.
For this comparison sample the first and second derivatives at nine points
per cubic, including its endpoints, and account for turns at joins. This
estimate guides selection. The separate collision test still checks the
interpolated path. Orthogonal candidates use unrounded bends for ranking.

Fixed connection layouts and ruler marks remain constraints. A ruler source
stays attached to its selected mark, and a fixed input layout keeps its mounted
input port. Ordinary legacy handle IDs remain geometry aliases, not evidence of
the edge's purpose. No anchor rule infers continuation or reference semantics
from the side on which a wire enters.

Use the visible mark's outer tip for both the drag preview and the saved
path. The number-only variant starts a chapter wire beside the digits.
On separate tracks, use the tip on the mark's own track. Keep the start flat
without a connection dot. Changing the style, track width, vertical range or
camera zoom recomputes this display position while preserving the source handle
ID. A reading band and a line map are passive layers. Scrolling moves the band
while the ports stay fixed.

Dragging must not make ports flicker between nearly equal candidates. A drag
release or a material change to node geometry may reconsider the pair, while
measurement noise must not rotate a stable connection. A clearly stale measured
handle is reconciled with the displayed card boundary before pathfinding; normal
handle protrusion is preserved.

A wire released on empty canvas creates a continuation whose input endpoint
stays at the release position. Placement uses the selected port and first
measured bounds, keeping viewport and zoom unchanged. Measurement correction
belongs to the same creation undo step.

### 2. Find a safe corridor with endpoint leads

For source point `S` and target point `T`, the unit directions `ds` and `dt`
are the outward normals of the two port sides. They are fixed for all curve
and elbow settings. The lead endpoints are

```text
A = S + sourceLead * ds
B = T + targetLead * dt
```

The source lead travels from `S` to `A`. The target lead travels from `B` to `T`
along `-dt`. Both straight segments are part of collision checking. The middle
route connects `A` to `B` and must join the leads in their tangent directions.
Reserve both leads before searching. Port ranking uses the native 25% bend
and 100% turn timing so that adjusting either curve slider leaves the selected
sides stable. The corridor search keeps its own 28-unit guide distance at
standard clearance, independent of the two visible straight ends.

Test the natural middle curve first. Search for a detour when that curve is
blocked. Search results describe a safe corridor, not the final SVG shape. Keep
the endpoint cards as obstacles even when avoidance of other cards is disabled.

`leadLength` is a preferred geometric length, not permission to cross a card. In
tight gaps, compress the available lead and clearance as necessary or select a
better permitted port pair. Do not make a straight lead pass through a neighbor
merely to reach the configured length. Completely overlapping cards can make a
valid route physically impossible; the existing visible fallback is not evidence
that such a route is collision-free.

On forward-facing opposing ports, reserve at least 45% of the axial gap
for the curved transition, even near alignment. Two long straight leads can
otherwise squeeze a small sideways displacement into a short, steep step.
Apply the same limit as the offset crosses zero to keep dragging continuous.
The two curve sliders leave the lead budget unchanged.

### 3. Draw and validate the selected style

With positive `leadLength`, curved output contains real SVG line segments around
its middle curve, conceptually `M S L A C ... B L T`. Multiple cubic segments may
be needed for a detour. The first and last cubic controls are
`C1 = A + hs * ds` and `C2 = B + ht * dt`. Reusing the lead directions keeps
both joins smooth. With `leadLength: 0`, the cubic starts and ends at the ports
with the same normal tangents.

At 25% bend, keep the native control distances. The 50% default uses the
same longer control arms as an explicit 50% setting. For facing
ports with middle span `G`, equal control lengths `H` and offset `D`, the
midpoint slope is `D / (G - H)`. At full bend, limit `H` to between 57% and
66% of `G` according to the transverse fraction of the chord. This keeps
forward motion through the midpoint and gives shallower offsets a gentler
turn. At zero bend retain enough arm for a smooth departure from each port.

At 100% perpendicularity, use the resulting curve. At lower values, split
a direct cubic halfway along its parameter and shorten the two outer
control arms. For a forward-facing pair, lengthen the two handles at the
shared midpoint by the same fraction. This spreads the turn across each
half while preserving the midpoint and its tangent direction. Estimate
the minimum useful arm from the endpoint radius
`3 * arm² / (2 * transverseDistanceToSecondControl)`. Limit that minimum
to 25–85% of the available arm and interpolate up to the full arm with
the slider. Detours already have interior joins, so only their outermost
arms change. The preview shows both lead tips and the endpoint tangents
on the full parameter span, keeping the guides continuous as the curve
switches between one cubic and two halves.

Control distances scale with the available span. A small fixed cap must not
flatten the middle of a long offset connection. An obstructed curve remains a
continuous curved route; changing orthogonal SVG commands into collinear cubic
commands and rounding the corners does not create that style.

Elbow routes retain orthogonal segments and use `cornerRadius` to round their
corners. A corner radius must fit its adjacent segments and available clearance;
rounding must also preserve the available straight lead before the first bend.
An oversized setting cannot consume the entire lead or cut through an obstacle.

Validate the final interpolated curves, not just the waypoint polygon or its
endpoint chord. Smoothing a safe polyline can cut inside a card. Bound the
forward arms at detour endpoints and limit shared tangents along monotone
axes even with zero lead. When the first safe fit has a tight turn, compare
the other safe tensions by turning cost. Labels and edge
actions must stay on the final rendered path. Shared endpoints keep deterministic
edge order; separation responds to real overlap or crossing rather than adding
a mandatory fan-out bend to every connection.

## User-adjustable parameters

The editor, previews and offline reader share geometry. The selection
inspector sets an individual path, Layout sets the source node's path,
and Settings supplies the device default, in that order. This precedence
decides only the path style. Shape and avoidance preferences apply across
canvases to every relevant path. Port eligibility, tangent continuity,
lead compression and bend penalties remain automatic.

The settings panel reads `EDGE_ROUTING_LIMITS` and
`DEFAULT_EDGE_ROUTING_SETTINGS` from `src/lib/edge-path-geometry.ts`.
Lengths use canvas coordinates. Ratio fields display as percentages.
The **Turn timing** control retains the stored `endpointPerpendicularity`
key for compatibility. The control changes when a turn starts. Its value
never rotates a port.

| Setting | Default | Allowed values | Contract |
| --- | --- | --- | --- |
| `defaultRoute` | `curve` | `curve`, `orthogonal` | Local default; a saved edge or source-node route choice still takes precedence. |
| `leadLength` | `2` | `0..120` | Preferred straight departure and arrival length along each port normal. Tight space may shorten the realized length. |
| `cornerRadius` | `12` | `0..64` | Preferred elbow corner rounding. Zero keeps sharp corners; segment lengths, leads, and clearance limit the realized radius. |
| `curvature` | `0.5` | `0..1` | Controls curved-route shape and control-arm lengths. |
| `endpointPerpendicularity` | `1` | `0..1` | Controls how soon each end of a curve turns away from the port normal. Leads, endpoint tangents and elbows keep their directions. |
| `avoidObstacles` | `true` | Boolean | Whether other displayed cards participate in obstacle avoidance. Endpoint cards still constrain their own routes. |
| `obstacleClearance` | `20` | `8..64` | Preferred spacing from other cards, with geometric compression for crowded arrangements. |

The sliders in `EdgeRoutingControls` normally cover 25–75% bend, 50–100%
turn timing and 0–8 px at each end. Numeric inputs accept the full ranges
above. A saved or typed value outside a slider's fine range expands that
slider to the full range. Keep its scale fixed during a drag or keyboard
adjustment. When focus leaves, use the fine range if the value fits.

Normalize restored values and one-off calls to finite bounded numbers. Keep
existing valid preferences and fill missing fields with the defaults. Valid
settings apply immediately. Incomplete numeric input remains a session draft under the existing
interaction contract. Do not mutate node positions or edge semantics while
changing these controls.

The path preview lets users drag either node or move it with the arrow keys.
Keep both nodes within the preview. Use isolated measured nodes and the
canvas port resolver so ports stay attached during a drag and are chosen
again on release. Keep positions across path changes until the user leaves
the page. Center the diagram without a visible caption. Include any shortened
straight length in the accessible description. The separate avoidance example fixes
the two facing ports to isolate the clearance effect. Hiding that example
retains the requested clearance. **Reset routing** restores all routing
values and clears their incomplete inputs, including hidden fields, without
touching the layout draft, stored edges, graph history or other preferences.

## Open-source review, 2026-12-08

The following official documentation was inspected for this change. Links track
upstream documentation and `main`/`master`; they describe the review evidence,
not a promise that later upstream versions behave identically.

| Project and source | Verified behavior | Decision for this project |
| --- | --- | --- |
| React Flow [`getBezierPath()`](https://reactflow.dev/api-reference/utils/get-bezier-path) and [`getSmoothStepPath()`](https://reactflow.dev/api-reference/utils/get-smooth-step-path) | Bézier and smooth-step utilities accept endpoints and sides. Smooth-step exposes `offset`, `borderRadius`, and `stepPosition`; these APIs do not take other-node obstacle geometry. | Continue calling the existing xyflow primitive. Port selection, fixed leads, and obstacle safety remain the application's responsibility. |
| X6 [routers](https://x6.antv.antgroup.com/en/api/registry/router/) and [connectors](https://x6.antv.antgroup.com/en/api/registry/connector/) | Manhattan routing returns obstacle-avoiding points and supports start/end direction constraints and padding. A separate connector makes straight, smooth, or rounded paths. Manhattan can fall back to non-avoiding orthogonal routing. | Retain the endpoint/router/connector separation and verify fallback geometry. Importing another diagramming framework is unnecessary for this change. |
| JointJS [routers](https://docs.jointjs.com/api/routers/) and [connectors](https://docs.jointjs.com/api/connectors/) | Manhattan routing has obstacle, direction, padding, and search-limit controls. Connectors render route points. Current documentation replaces deprecated `rounded` with `straight` using cubic corners. | Use the architecture as a reference; do not copy covered implementation or assume a smooth connector alone provides avoidance. |
| [libavoid-js](https://github.com/Aksem/libavoid-js/blob/master/README.md), libavoid [connection pins](https://www.adaptagrams.org/documentation/classAvoid_1_1ShapeConnectionPin.html), and [routing parameters](https://www.adaptagrams.org/documentation/namespaceAvoid.html) | An incremental framework-independent orthogonal/polyline router compiled to WebAssembly. Pins with the same class ID provide endpoint candidates; direction constraints, checkpoints, clearance, and penalties are available. | A possible future routing backend if graph-wide routing demands justify it. This change does not add WASM loading, lifecycle, or deployment work while duplicating existing avoidance. Curved rendering and lead guarantees would still require an adapter. |
| React Flow Smart Edge [API](https://tisoap.github.io/react-flow-smart-edge/docs/api/get-smart-edge/), [provider](https://tisoap.github.io/react-flow-smart-edge/docs/api/smart-edge-provider/), and [repository](https://github.com/tisoap/react-flow-smart-edge) | Grid-based pathfinding with padding, configurable drawing, floating endpoints, and current provider/Worker support. Native paths are used while pending or on failure; current defaults also skip routing for a clear direct line and during dragging. | Do not replace the local router: the default native fallbacks do not establish fixed straight leads or full-route port optimization, and existing offline rendering would need a second integration. |
| ELK [layered layout](https://eclipse.dev/elk/reference/algorithms/org-eclipse-elk-layered.html), [port constraints](https://eclipse.dev/elk/reference/options/org-eclipse-elk-portConstraints.html), and [elkjs](https://github.com/kieler/elkjs) | A layout engine with orthogonal routing and configurable port constraints; elkjs computes diagram positions rather than rendering or styling them. | Keep layout decisions separate from rerouting a manually positioned canvas. Changing node placement is not a substitute for fixing automatic ports. |

An upstream [libavoid issue about ignored pin costs](https://github.com/mjwybrow/adaptagrams/issues/86)
was open at review time. It is a reported limitation, not a local reproduction.
A future libavoid adoption must verify the selected version before depending on
pin costs for preferred-side or previous-port stability.

## Licensing and adoption

- xyflow and X6 use the [MIT](https://github.com/xyflow/xyflow/blob/main/LICENSE)
  [license](https://github.com/antvis/X6/blob/master/LICENSE). The direct adoption
  remains the existing `@xyflow/system` dependency; no X6 implementation is
  included by this decision.
- JointJS core uses [MPL-2.0](https://github.com/clientIO/joint/blob/master/LICENSE).
  Its architectural separation informs the local implementation; no JointJS
  source is copied or adapted here.
- libavoid-js uses [LGPL-2.1](https://github.com/Aksem/libavoid-js/blob/master/LICENSE).
  React Flow Smart Edge uses [MIT](https://github.com/tisoap/react-flow-smart-edge/blob/main/LICENSE),
  and elkjs uses [EPL-2.0](https://github.com/kieler/elkjs/blob/master/LICENSE.md).
  These alternatives were evaluated, not added as dependencies.

## Acceptance cases

- Create a branch, drag it around its parent, release, zoom out and back in,
  then reopen the canvas and export to offline HTML. Check attached tips,
  arrowless two-way branches, branch identity and stable routes at each stage.
  On a shared port, only one-way arrivals reserve space for arrowheads.
  Additional candidate scoring can affect initial display and drag release.
  Compare pan and edit timings on the same fixture and machine.
- Sweep opposite sides, signed offsets, spans and slider extremes. Require
  forward tangents through the midpoint. Check local turn and radius on
  shallow links and inspect broad obstructed links at multiple settings.
- Reproduce the two skill-download cards with the intervening lower card. An
  automatic bottom-to-left pair competes with opposing-side pairs using feasible
  route cost, without passing through the intervening card.
- Exercise all source and target side combinations, fixed input layouts, and
  ruler sources. A port's side never changes an edge's context meaning.
- Facing aligned endpoints stay straight. Offset curves have real normal leads
  at positive `leadLength` and smooth joins at every perpendicularity setting.
- Setting `leadLength` to zero removes the straight segments and preserves both
  normal tangents. Lower perpendicularity makes the curve turn sooner at either
  end. Narrow gaps compress leads before they can cross.
- Curvature, lead length, elbow radius, avoidance, and clearance changes have
  their documented effect. Radius limits preserve leads and do not cut cards.
- Interpolated curved detours and rounded elbow detours avoid node interiors in
  geometrically feasible cases. Impossible overlaps remain a distinct fallback.
- Moving or resizing cards gives finite visible paths, stable close ties, and
  reconsideration when geometry changes enough to favor another port pair.
- Shared-source and shared-target ordering is deterministic. Overlap and crossing
  checks use geometry, not the number of commands in an SVG path.
- The design preview, live canvas, and offline HTML reader use the same routing
  settings and geometry. Legacy settings normalize without invalid coordinates.
- Changing route style does not move nodes, reorder context, or alter model input.
