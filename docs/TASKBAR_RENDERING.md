# Taskbar rendering

Last verified against GNOME Shell 51.2 on 2026-12-20.

## Purpose

The taskbar renders the authoritative `WindowOrder` as a row of window items in
the GNOME top panel. `TaskbarIndicator` (`src/taskbarIndicator.js`) is the panel
integration point in the left section immediately after the workspace
indicator.

Components:

| Component | File | Responsibility |
|---|---|---|
| `TaskbarIndicator` | `src/taskbarIndicator.js` | Panel button hosting the taskbar; owns teardown |
| `Taskbar` | `src/taskbar.js` | Container synced to `WindowOrder` membership and order |
| `WindowButton` | `src/windowButton.js` | One window item: icon, focus pill, title, tooltip, click actions |
| `MarqueeLabel` | `src/marqueeLabel.js` | Clipped, edge-faded, continuously scrolling title viewport |
| `WindowContextMenu` | `src/windowContextMenu.js` | Right-click menu: window actions and workspace movement |
| `OverflowMenu` | `src/overflowMenu.js` | Hidden-window menu with icon, marquee title, close, activation |

Data flow is one-directional:

```
WindowTracker ──membership──▶ WindowOrder ──order──▶ Taskbar ──▶ WindowButton ──▶ MarqueeLabel
       └─────────────── property changes ──────────────────────────┘
```

`Taskbar` subscribes to `WindowOrder` for membership/order events and to
`WindowTracker` for per-window property changes. It never maintains a second
ordering: actor order is always reconciled from `WindowOrder.entries`.

## Initialization and teardown

`Taskbar` connects its listeners first, then synchronously seeds buttons from
`order.entries`. Because GJS is single-threaded, no event can interleave
between subscription and seeding. Seeding emits no events and buttons are
created in authoritative order.

Lifecycle order in `extension.js` is dependency order on enable and reverse
order on disable:

1. `WindowTracker`
2. `WindowOrder`
3. `TaskbarIndicator` (which owns `Taskbar`, all `WindowButton`s, and their
   `MarqueeLabel`s)

`Taskbar`, `WindowButton`, `MarqueeLabel`, and `OverflowWindowItem` perform
cleanup from Clutter's `destroy` signal, which is emitted from
`Clutter.Actor.dispose()` for both an explicit `destroy()` and C-side parent
destruction. Cleanup is idempotent: it disconnects tracker/order handlers,
cancels GLib sources, stops the marquee timeline, removes and destroys chrome
tooltips, and destroys owned menus and child actors. No actors, signal
handlers, marquee timelines, or tooltip actors survive disable.

## Ordering synchronization

- `window-added` appends a button; `window-removed` destroys it.
- `window-moved` and `left-expansion-applied` reconcile actor positions from
  the model.
- Position reconciliation walks the authoritative sequence and moves any
  mismatched child to its target index via remove/insert, preserving the
  invariant that actor order equals model order.
- Duplicate additions are ignored by window id, and unknown removals are
  ignored.

## Icon sizing and styling

The panel theme sizes status icons with the inherited CSS `icon-size`
property (`#panel .panel-button .system-status-icon` is `1.091em` in the
default shell theme). `TaskbarIndicator` resolves it at construction by
placing a temporary `St.Icon` with the `system-status-icon` class inside the
Activities panel button, reading `St.ThemeNode.lookup_length('icon-size',
false)`, dividing by `St.ThemeContext`'s scale factor (the value is returned in
physical pixels), and destroying the probe immediately. This follows the same
API `St.Icon` and the Shell's own icon grids use, so custom themes and font
scaling are respected instead of assuming a fixed ratio.

If the theme or panel anchor is unavailable, the value falls back to 16
logical pixels and a warning with the reason is logged. The size is computed
once; a runtime theme change requires re-enabling the extension. The same size
is passed to `WindowEntry.createIconTexture()` /
`Shell.App.create_icon_texture()` and to fallback `St.Icon`s. St handles the
device scale factor; the value is logical pixels.

The outer `TaskbarIndicator` is a pure container: it has `track_hover: false`,
no focus, no border, and zero horizontal padding, so it never shows a hover pill
of its own. Individual items keep the theme's `panel-button` style class, use
the standard 12 px horizontal panel padding, and expand to fill the panel
height. Their hover highlight therefore has the same pill geometry as other
panel components instead of being a smaller nested pill. The icon and title are
separated by a 6 px spacer that is hidden whenever the title viewport is hidden,
so inactive items keep symmetric padding around the icon.

The focused pill deliberately has no background or shadow override: it keeps
the theme's own `:checked` inset highlight. Both `:hover` and `:checked`
highlights are painted inside the 3 px transparent border, so the focused pill
covers exactly the same vertical area as the hover pills of other panel
components. `stylesheet.css` also adds inter-item spacing.

## Focus pill and title

The focused window's item becomes a pill: the application icon followed by the
title viewport. Inactive items show only the icon.

- Pill width and height are fixed by composition, not by title length: the
  title viewport is a fixed `4 * iconSize` wide (`64px` at the standard panel
  icon size) and `iconSize + 2` high. The viewport width is unchanged by this
  refinement. The focused style class is `gnome-minitaskbar-pill`, alongside
  the theme's `:checked` state.
- The pill currently expands to the right of its icon. Choosing leftward
  expansion and the panel-space calculation is Phase 8.
- Expansion/retraction animates the title viewport width; the icon grows when
  the window opens and shrinks when it closes. Durations and easing live in
  `src/animations.js`.
- The title viewport uses `clip_to_allocation`, so text can never escape it.
- The title is single-line: newlines in a window title are replaced by spaces.

### Marquee scrolling

`MarqueeLabel` is a single `St.DrawingArea` that paints the title with
Cairo/Pango. Two copies of the text are drawn exactly one period apart, where
`period = textWidth + gap`; the blank gap always separates the end of the title
from its repetition. Because both copies come from the same layout, the loop is
seamless with no pause and no jump at the wrap point.

While the window is focused and the text is wider than the viewport, one
`Clutter.Timeline` associated with the marquee actor advances the offset from
`0` to `period` and repeats, calling `queue_repaint()` on each `new-frame`. The
timeline is driven by the compositor frame clock instead of a free-running
GLib timeout, so updates are synchronized with painting and do not accumulate
extra repaints. Text width is measured with a `Pango.Layout` from the widget's
own Pango context and theme font.

- Scroll speed is 30 logical pixels per second.
- Short titles do not move and draw no edge fades.
- Losing focus stops the timeline and resets the offset to zero.
- A title change restarts measurement and scrolling with the new text.
- Exactly one timeline exists per marquee; it is stopped in the actor's
  `destroy` handler (and automatically stops with the actor).

### Edge fading

The fade is a true alpha gradient applied as a Cairo mask over the drawn text:
the text is rendered into a group, then masked with a horizontal linear
gradient that is transparent at both edges and opaque in the middle (10 px fade
width). No background-colored overlay is involved, so the text fades correctly
over the focused pill, the panel, and the transparent overview panel, where a
panel-derived color could never match. Short titles skip the mask entirely.

The text color is supplied by the taskbar item while it is inside the panel
(the `panel-button` style defines it). The marquee never queries the theme
itself, so a closing item reparented to the UI group cannot produce
"color not found" warnings.

## Tooltip

Hovering an item shows a tooltip below the panel. It reuses GNOME Shell's own
tooltip styling: the label is a plain `St.Label` with the native `dash-label`
style class, added to the shell's chrome layer with
`Main.layoutManager.addChrome()`, exactly like the dash's hover labels
(`js/ui/dash.js`, `DashItemContainer.label`).

Native appearance comes from the shell theme rule shared by dash labels,
window-preview captions, and screenshot tooltips:

```css
.dash-label, .window-caption, .screenshot-ui-tooltip {
  background-color: rgba(0, 0, 0, 0.9);
  border: 1px solid rgba(255, 255, 255, 0.1);
  color: #ffffff;
  border-radius: 999px;
  padding: 6px 12px;
  text-align: center;
}
```

No custom colors, padding, or radius are defined by the extension. The only
adaptation is anchoring: the tooltip is centered on the taskbar item, clamped to
the monitor, and placed below the panel using the theme's own `-y-offset` value
(the same custom property the dash uses for its label). It is non-reactive and
non-focusable, shown for focused and inactive windows alike, and displays the
complete window title.

Like `DashItemContainer`, each button owns one persistent tooltip label created
at construction: hovering shows it, leaving hides it, and the button's
`destroy` handler removes it from chrome and destroys it. Reusing the actor
avoids the unallocated-actor destruction race that a create-per-hover design
needs a delayed cleanup for, and leaves no GLib source behind. Hover uses a
300 ms delay like the dash, and tooltips are suppressed while a taskbar drag is
active or any taskbar popup (context menu or overflow menu) is open - the same
state the Dash expresses through `shouldShowTooltip()`. Opening a popup also
cancels a pending hover timeout and hides the current tooltip.

Horizontal position uses the label's **natural** preferred width, not its
minimum. Measured in the isolated shell, `St.Label` with `dash-label` styling
returns a padding-only minimum (27 px) while the natural width is the full
single-line text (41 px for `Hi`, 883 px for a long title). Using the minimum
would mis-center every tooltip and break monitor-boundary clamping for long
titles; using the natural width keeps short titles centered and clamps long
titles inside the monitor.

Hover is driven by `Clutter.Actor`'s `hover` property (`track_hover` is true).
`showTooltip()`/`hideTooltip()` are public so automation can verify the actor
independent of pointer delivery.

## Interaction

### Left click

`WindowButton` handles the `St.Button::clicked` signal (primary button only):

- Focused, non-minimized window: minimize it.
- Any other window: unminimize it if minimized, then activate it through
  `Main.activateWindow()`, which switches to its workspace when necessary.

Activation never changes the maximized/unmaximized state. A minimized window
is always treated as restorable, even if focus bookkeeping has not caught up
with the minimization yet.

### Right click and context menu

Pressing button 3 on an item emits `context-menu-requested`; `Taskbar` opens a
`WindowContextMenu` anchored to that button. Only one context menu is kept: a
new right-click or extension disable destroys the previous one.

The menu contains:

- **Minimize** or **Restore**, depending on `Meta.Window.minimized`. Restore
  unminimizes and activates the window.
- **Maximize** or **Unmaximize**, depending on `Meta.Window.is_maximized()`.
- **Close**, which calls `Meta.Window.delete()`.
- A workspace list after a separator, one row per workspace, labeled
  `Workspace N` with a dot ornament on the workspace currently containing the
  window. Sticky windows have no dot because they are on all workspaces.

The standard labels come from GNOME Shell's translation domain, using the
exact msgids of the Shell's own window menu: `Hide` (minimize), `Restore`
(restore or unmaximize), `Maximize`, and `Close`. Workspace entries reuse
Mutter's `Workspace %d` (the generated workspace name); there is no generic
`Move to Workspace` title anymore because the workspaces are listed directly.
See `docs/ARCHITECTURE.md`. Actions are disabled when the window reports that
it cannot be minimized, maximized, or closed, and each action re-checks the
capability and managedness immediately before running. The menu watches the
window's `unmanaged` signal, so a menu left open over a closed window becomes a
no-op instead of touching a disposed window. Application responsiveness is not
consulted, so an unresponsive application can still be minimized or closed.

Selecting a workspace calls `Meta.Window.change_workspace()`. If the window was
focused, the destination workspace is also activated; otherwise the active
workspace, focus, and activation state are left untouched.

The menu is a `PopupMenu.PopupMenu` registered with `Main.panel.menuManager`, so
the shell handles modality, outside-click dismissal, and Escape. Its actor is
added to `Main.uiGroup` and destroyed with the taskbar. The menu is a snapshot
of window state when opened and intentionally does not update live.

### Drag and drop

Each `WindowButton` owns a `Clutter.PanGesture` restricted to the primary
button with an 8 px recognition threshold. Once recognized, the gesture
provides a pointer grab so motion continues after the pointer leaves the item.
`WindowButton` translates gesture callbacks into `drag-begin`,
`drag-update(stageX)`, `drag-end`, and `drag-cancel` signals; the pointer event
delivery itself is the only part not automated headlessly.

`Taskbar` owns the drag state and keeps `WindowOrder` authoritative throughout
the gesture:

- On `drag-begin`, it records the dragged id, its original index, the pointer
  grab offset, and the set of visible item ids, and sets a grabbing cursor.
- On `drag-update`, it compares the pointer's stage X coordinate only with the
  items that were visible when the drag started, so the target index is always
  inside the visible taskbar prefix. `WindowOrder.moveToIndex()` is applied
  when the target changes. The dragged item is translated to follow the
  pointer while the other items animate into their new slots; it is excluded
  from those displacement animations.
- Overflow redistribution is suspended for the entire drag. Windows can never
  move between the taskbar and the overflow menu while an item is held.
- Child reordering uses `set_child_at_index()` rather than remove/insert, so
  the active pan gesture is not cancelled by moving the dragged actor.
- On `drag-end`, the current order is kept. On `drag-cancel`, the item is moved
  back to its original index, restoring the exact pre-drag sequence. Both
  restore the cursor and resume overflow redistribution.

The dragging item receives the `gnome-minitaskbar-dragging` style hint.

Under RTL, `St.BoxLayout` mirrors the logical order. `_getDragTargetIndex()`
reads the taskbar's text direction and compares pointer positions against item
midpoints in the reading direction, so logical insertion indices stay correct.
LTR behavior is unchanged. Full RTL visual parity (pill expansion, overflow
placement) could not be exercised in the headless compositor, where RTL child
allocation did not produce stable geometry; it needs an interactive check.

## Accessibility and keyboard interaction

Taskbar items are `St.Button`s with `can_focus: true`, an accessible push-button
role (provided by St), and the window title as `accessible_name` (kept in sync
with title changes). St.Button natively activates them with Space or Return
(`st_button_key_press`), and the overflow button is focusable the same way.
The overflow menu items are standard `PopupMenu` items, which are focusable and
navigable with the arrow keys while the menu is open.

The context menu is also reachable without a pointer: the Menu key or Shift+F10
on a focused item emits `context-menu-requested`. Because the request is made
from the key event, `PopupMenu.open()` starts key navigation on the first menu
item automatically; Escape and outside clicks dismiss it through
`Main.panel.menuManager`. The overflow button toggles its menu with Space,
Return, the Menu key, or Shift+F10. Plain F10 is left to the shell.

The `TaskbarIndicator` container itself keeps `can_focus: false`: it has no
action of its own, and its accessible name (`Window taskbar`) describes the
group.

## Overflow

When the taskbar items do not fit the available panel width, an overflow button
appears and the windows that do not fit are listed in its popup.

### Available width and distribution

`Taskbar` computes the maximum width available to it from the panel's left
section cap: the panel allocates at most half of the space left after the
center section to the left box (the same calculation as `Panel.vfunc_allocate`),
minus the widths of the other visible left-box children and box spacing. Using
the cap rather than the current left-box allocation matters: once the left box
is narrower than the cap, its allocation equals the current content width, and
using that value would permanently pin items in overflow even after windows
close. The panel actor tree is walked through public children (identified by
their stable `panelLeft`/`panelCenter` names) and the Activities button's
container; no private panel properties are used.

The distribution algorithm:

1. Measure every item's width and the taskbar spacing. For the focused item,
   the fixed expanded composition is used as a lower bound because Clutter's
   preferred-width cache may still hold the compact width right after the focus
   event.
2. If the total fits, show all items and remove the overflow button.
3. Otherwise, reserve the overflow button's own width plus spacing.
4. Keep the longest prefix of the authoritative order that fits the remaining
   budget; everything after it is overflow.
5. Reapply on order changes, focus changes, and panel/left-box allocation changes or monitor configuration changes through a coalesced idle callback.

The main taskbar therefore always shows an authoritative prefix and the
overflow menu an authoritative suffix.

### Pill expansion and persistent reordering

The focused item is expanded by default. If it already fits in the visible
prefix, it expands to the right and no reordering happens.

If it does not fit, the pill expands to the left:

1. Compute how many immediately preceding items fit alongside the expanded
   pill inside the budget (available width minus the overflow button).
2. Persistently displace the rest by calling
   `WindowOrder.displaceForLeftExpansion()`: the focused item moves forward and
   the displaced items go behind the remaining sequence with their relative
   order preserved.
3. The resulting order change queues another distribution pass, which now
   renders the pill inside the visible prefix.

This keeps the authoritative array, actor order, and overflow contents
consistent, and the reordering is permanent after the pill retracts. Focus
changes near the start, middle, and end of the sequence all converge to a
single displacement because the expanded width is computed deterministically
rather than read from a stale allocation.

A window opened while overflow is active is remembered as new; when it receives
focus it is moved to the front of the authoritative order, so it appears first
in the taskbar instead of being buried in the overflow suffix. Windows that are
already open when the extension starts are not treated as new.

### Overflow button

A `panel-button` taskbar item with a `view-more-symbolic` icon, kept as the last
child of the taskbar. It is added to the actor tree only while overflow is
needed and removed otherwise, so existing child-count invariants and tests are
unaffected when everything fits. Left click toggles the menu; right click does
the same.

### Overflow menu

`OverflowMenu` owns a `PopupMenu.PopupMenu` anchored to the overflow button,
added to `Main.uiGroup` and registered with `Main.panel.menuManager`.

Each `OverflowWindowItem` contains:

- the application icon (recreated on application change);
- a fixed-width `MarqueeLabel` with the window title, scrolling only while the
  menu is open;
- a close button with `window-close-symbolic`.

Left click activates the item. Right click on the item does the same. Activation
unminimizes if needed, activates the window through `Main.activateWindow()`,
closes the menu, and calls `WindowOrder.moveToFront()`, which triggers the
distribution recalculation.

The close button deletes the window with `Meta.Window.delete()`; the tracker
then removes the entry and the menu collapses the row with a height/opacity
animation before destroying it, so remaining rows shift upward smoothly.

The menu is live, not a snapshot: `Taskbar` calls `OverflowMenu.sync()` after
every order or distribution change, and the menu reorders its items to match the
authoritative sequence. It never keeps an independent order.

## Animations

Durations and easing are centralized in `src/animations.js`.

- **Pill expansion/retraction** eases the title viewport width between 0 and
  its fixed width. Marquee scrolling is enabled only after expansion completes
  and stops immediately when retraction starts. A generation counter
  invalidates callbacks from superseded transitions, so rapid focus changes
  converge on the final state without stale callbacks.
- **Opening** scales and fades a new item in (0.6 → 1). If it is focused, the
  pill expands only after the icon growth completes.
- **Closing** detaches a visible item into `Main.uiGroup` at its last stage
  position, retracts its pill, then scales/fades it out before destroying it.
  Items already hidden in overflow are destroyed directly.
- **Displacement** is FLIP-style: the pre-change visual X position of every
  visible item is compared with the target layout computed from the
  authoritative order, and the difference is eased back to zero with a
  translation transition. This covers reordering, window closure, overflow
  entry/return, and manual moves.
- **Overflow button** transitions scale/opacity on appearance and removal. The
  overflow menu keeps its own row-collapse animation.
- `WindowButton.destroy()` and `Taskbar.destroy()` remove all transitions and
  destroy in-flight closing actors, so no animation callback can reference a
  destroyed actor.
- Overflow redistribution is deferred while any pill/open/close animation is
  running or while a drag is active, then resumed when the last one settles.
  This prevents intermediate allocations from moving items between the taskbar
  and overflow or stacking new transitions on running ones.
- Items hidden in overflow settle their pill state synchronously instead of
  animating, because hidden actors receive no frame updates and would
  otherwise leave a pending animation forever.

## Application and title updates

- `window-changed(entry, "app")` recreates the icon actor. `Shell.App` icon
  actors remain bound to the app object they were created from, so rebinding is
  not sufficient.
- `window-changed(entry, "title")` updates the marquee text, the accessible
  name, and the tooltip text if one exists.
- The tracker coalesces `tracked-windows-changed` refreshes; the taskbar only
  reacts to the resulting app events.

## Tests

`tests/automation/phase4.js`, `tests/automation/phase5.js`,
`tests/automation/phase6.js`, `tests/automation/phase7.js`,
`tests/automation/phase8.js`, and `tests/automation/phase9.js` run in the
isolated headless shell:

```sh
gnome-extensions pack -f -o dist --extra-source=src .
./scripts/run-headless-test.sh \
    --extension dist/minitaskbar@luiz-fll.github.io.shell-extension.zip \
    tests/automation/phase4.js
./scripts/run-headless-test.sh \
    --extension dist/minitaskbar@luiz-fll.github.io.shell-extension.zip \
    tests/automation/phase5.js
./scripts/run-headless-test.sh \
    --extension dist/minitaskbar@luiz-fll.github.io.shell-extension.zip \
    tests/automation/phase6.js
./scripts/run-headless-test.sh \
    --extension dist/minitaskbar@luiz-fll.github.io.shell-extension.zip \
    tests/automation/phase7.js
./scripts/run-headless-test.sh \
    --extension dist/minitaskbar@luiz-fll.github.io.shell-extension.zip \
    tests/automation/phase8.js
./scripts/run-headless-test.sh \
    --extension dist/minitaskbar@luiz-fll.github.io.shell-extension.zip \
    tests/automation/phase9.js
```

Phase 4 coverage:

- one rendered button per eligible window, in stable-sequence order;
- actor order matching `WindowOrder` after append, close, drag reorder,
  overflow activation, and leftward expansion;
- focused `:checked` state following GNOME focus, and inactive items unmarked;
- windows on other workspaces remaining rendered;
- title and application/icon refresh propagation;
- panel height unchanged with items present;
- item hover pill matching the panel height with standard horizontal padding,
  and the outer indicator not tracking hover;
- extension stylesheet loading (compact item padding);
- complete actor teardown on disable and correct re-render on re-enable.

Phase 5 coverage:

- focused pill with icon and title; only the focused item exposes its title;
- fixed viewport and pill width/height across short, long, and changed titles;
- marquee offset advancing over time with period equal to text width plus gap,
  and the laid-out repetition offset matching that period;
- edge fades present only for scrolling titles (true alpha mask with a positive
  fade width);
- marquee stopping and resetting when focus moves away;
- tooltip content, style, non-reactive placement below the panel, for focused
  and inactive windows;
- one persistent tooltip actor reused across hover cycles, with a tracked and
  cancellable hover delay;
- marquee timeline and tooltip teardown on disable, and restart on re-enable;
- C-side parent destruction stopping the marquee timeline through the
  `destroy` signal.

Phase 6 coverage:

- left-click minimizing the focused window and restoring it when minimized;
- activating an inactive window without maximizing it;
- maximized state preserved across click minimize/restore;
- right-click signal opening a menu anchored to the clicked button;
- state-dependent Minimize/Restore and Maximize/Unmaximize labels and actions;
- Close removing the window and its taskbar item;
- workspace list listing every workspace with exactly one dot on the
  window's workspace;
- moving an inactive window leaving the active workspace and focus unchanged;
- moving the focused window following it to the destination workspace;
- pointer-drag signal path committing intermediate positions to `WindowOrder`,
  with actor order matching the model at every step;
- drag cancellation restoring the exact pre-drag sequence;
- drag state cleared safely when the extension is disabled mid-drag;
- context menu actor destroyed on disable;
- closing an unresponsive-but-managed window from the menu, and a captured
  menu becoming a no-op after its window is unmanaged;
- keyboard context menu via the Menu key and Shift+F10 (plain F10 ignored),
  with focusable, named taskbar items.

Phase 7 coverage:

- overflow button hidden with no windows and shown only when items do not fit;
- available width measured and the rendered row (items plus overflow button)
  fitting it;
- main taskbar as the authoritative prefix and overflow as its suffix, with no
  duplicate buttons;
- overflow button as the last taskbar child;
- overflow menu items matching the hidden entries in order, each with icon,
  title marquee, viewport, and close button;
- long overflow titles scrolling with an alpha edge fade;
- live menu reorder after `WindowOrder` changes;
- activation focusing the window, moving it to the front, closing the menu, and
  making it visible in the main taskbar;
- close-button removal with the animated row collapse;
- menu actor destroyed when the extension is disabled with the menu open;
- overflow button and menu entries disappearing once enough windows close.

Phase 8 coverage:

- an overflow item returning to the taskbar as soon as a visible window
  closes and width is freed;
- dragging with overflow present: grabbing cursor, pointer-following
  translation, frozen overflow membership and visible count, cursor restored
  on release;
- leftward expansion of an overflowed focused window: exactly one persistent
  displacement, the focused item moving forward, and displaced entries keeping
  their relative order behind the rest;
- rightward expansion of the front pill with no reordering events;
- a newly focused window moved to the front while overflow is active;
- three repeated focus changes while overflow is present, each keeping the
  focused item visible and the model/actor/overflow consistent;
- the overflow menu staying in authoritative order through an animated row removal;
- manual reordering recalculating the layout and actor order.

Phase 9 coverage:

- pill expansion observed as a width transition and completing at the fixed width;
- pill retraction starting from an expanded width, ending at zero, and removing
  the pill style;
- six rapid focus changes converging to exactly one expanded pill with no
  lingering width transitions;
- new-window icon growth observed at creation, completing at full scale and
  opacity, followed by pill expansion when focused;
- closing an inactive window: overlay reparented to `Main.uiGroup`, tracked in
  the closing set, destroyed after its animation, with bookkeeping cleared;
- reorder displacement observed as a translation transition that settles to
  zero;
- overflow button appearing with its transition complete, then fading out and
  being removed after a mass window closure;
- identity-based animation accounting: a stale completion cannot settle a
  newer animation;
- overflow button keyboard focus, panel-width recovery after a failed lookup,
  and coalescing/cancellation of layout sources;
- teardown during an active pill animation leaving no closing animations or
  taskbar actors behind.

Phase 10 coverage (`tests/automation/phase10.js`):

- three windows from one application sharing an app id and all having icons;
- windows from distinct applications having distinct app ids;
- windows on another workspace, sticky windows, and returning them, all staying tracked;
- minimized and maximized state tracking and restoration;
- a long title applied dynamically reaching both the accessible name and the marquee;
- four windows opened and closed rapidly leaving no taskbar items;
- shrinking and restoring available panel width by adding/removing a panel actor, with overflow appearing and shrinking accordingly;
- five enable/disable reload cycles, each verifying destroyed buttons, cleared entries, and menu manager, panel left box, and UI-group actor counts returning to the disabled baseline;
- final teardown followed by window activity that must not reach the destroyed tracker.

## Known limitations

- Actual pointer hover cannot be synthesized in the current headless automation
  environment. Hover setup is verified structurally (`reactive`,
  `track_hover`, `panel-button` class), and the tooltip is verified through its
  public show/hide methods.
- Actual pointer clicks, right-clicks, and drags cannot be synthesized either.
  The button's `clicked`, `context-menu-requested`, and drag signals are
  emitted directly, exercising the same handlers that the pointer gestures
  reach; the event-delivery layer itself is not automated. Drag behavior
  verified this way includes frozen overflow membership, pointer-follow
  translation, grabbing cursor state, and cancellation.
- Animation smoothness, easing appearance, and frame pacing cannot be judged in
  the headless environment. The automated tests assert transitions exist,
  sequences complete, rapid changes converge, and final state is consistent;
  visual inspection is done interactively with the Devkit.
- Items moving into overflow are hidden immediately; the displacement of the
  remaining items and the overflow button transition are animated.
- Destroying animated taskbar actors can produce non-fatal `St`/`Clutter`
  allocation criticals from the shell during teardown. They are a teardown race
  in the shell's layout queue, produce no JavaScript errors, and do not affect
  taskbar function. This is documented rather than worked around.
- Drag target calculation assumes a left-to-right taskbar layout; RTL panel
  layout is not handled yet.
- Panel/monitor geometry changes are wired to the layout through allocation
  signals, but changing the monitor configuration cannot be exercised in the
  current headless automation environment.
