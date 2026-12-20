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

`Taskbar.destroy()` disconnects tracker/order handlers, destroys every button,
and destroys the container. `WindowButton.destroy()` stops and destroys its
marquee and tooltip. `MarqueeLabel.destroy()` cancels its scrolling timeout
before destroying the actor subtree. No actors, signal handlers, marquee
timers, or tooltip actors survive disable.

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

The panel theme sizes status icons at `1.091em` relative to the panel font
(`#panel .panel-button .system-status-icon` in the shell theme).
`TaskbarIndicator` derives the icon size from the Activities button's theme
font size at construction:

```
iconSize = round(panelFontSize * 1.091)
```

with a fallback of 16 logical pixels. The same size is passed to
`WindowEntry.createIconTexture()` / `Shell.App.create_icon_texture()` and to
fallback `St.Icon`s. St handles the device scale factor; the value is logical
pixels.

Items use the theme's `panel-button` style class so hover (`:hover`) and
focused (`:checked`) appearances are the native GNOME panel highlight rather
than an extension-defined imitation. `stylesheet.css` only overrides horizontal
padding to keep items compact, adds inter-item spacing, styles the title and
tooltip, and provides the fade overlay hook.

## Focus pill and title

The focused window's item becomes a pill: the application icon followed by the
title viewport. Inactive items show only the icon.

- Pill width and height are fixed by composition, not by title length: the
  title viewport is a fixed `4 * iconSize` wide (`64px` at the standard panel
  icon size) and `iconSize + 2` high. The focused style class is
  `gnome-minitaskbar-pill`, alongside the theme's `:checked` highlight.
- The pill currently expands to the right of its icon. Choosing leftward
  expansion and the panel-space calculation is Phase 8.
- Expansion/retraction is currently instantaneous. Coordinated pill animation
  is Phase 9.
- The title viewport uses `clip_to_allocation`, so text can never escape it.
- The title is single-line: newlines in a window title are replaced by spaces.

### Marquee scrolling

`MarqueeLabel` lays out two copies of the title in a box with a blank gap of
`1.5 * iconSize` between them. While the window is focused and the text is
wider than the viewport, a 16 ms `GLib` timeout advances the box translation
from `0` to `-(textWidth + gap)` and wraps. At the wrap point the second copy is
exactly where the first started, so scrolling is continuous with no initial or
final pause.

- Scroll speed is 30 logical pixels per second.
- Short titles do not move and show no edge fades.
- Losing focus removes the timeout and resets the offset to zero.
- A title change restarts measurement and scrolling with the new text.
- The timeout is removed in `destroy()`.

### Edge fading

Two gradient overlays, 10 px wide, sit at the left and right edges of the
viewport above the text. Their colors are generated at runtime from the panel's
theme background color, fading from that color to transparent. They are shown
only while the marquee is scrolling, so short titles remain fully legible.

## Tooltip

Hovering an item shows a tooltip below the panel:

- white background and black text (`gnome-minitaskbar-tooltip` style class);
- the complete window title;
- horizontally centered on the item and clamped to the monitor, vertically
  placed just below the panel;
- non-reactive and non-focusable, so it cannot intercept pointer events;
- shown for both focused and inactive windows;
- hidden and destroyed when hover ends.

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
- **Move to Workspace**, a submenu listing every workspace as
  `Workspace N` with a dot ornament on the workspace currently containing the
  window. Sticky windows have no dot because they are on all workspaces.

Selecting a workspace calls `Meta.Window.change_workspace()`. If the window was
focused, the destination workspace is also activated; otherwise the active
workspace, focus, and activation state are left untouched.

The menu is a `PopupMenu.PopupMenu` registered with `Main.panel.menuManager`, so
the shell handles modality, outside-click dismissal, and Escape. Its actor is
added to `Main.uiGroup` and destroyed with the taskbar.

## Application and title updates- `window-changed(entry, "app")` recreates the icon actor. `Shell.App` icon
  actors remain bound to the app object they were created from, so rebinding is
  not sufficient.
- `window-changed(entry, "title")` updates the marquee text, the accessible
  name, and the tooltip text if one exists.
- The tracker coalesces `tracked-windows-changed` refreshes; the taskbar only
  reacts to the resulting app events.

## Tests

`tests/automation/phase4.js`, `tests/automation/phase5.js`, and
`tests/automation/phase6.js` run in the isolated headless shell:

```sh
gnome-extensions pack -f -o dist --extra-source=src .
./scripts/run-headless-test.sh \
    --extension dist/gnome-minitaskbar@local.shell-extension.zip \
    tests/automation/phase4.js
./scripts/run-headless-test.sh \
    --extension dist/gnome-minitaskbar@local.shell-extension.zip \
    tests/automation/phase5.js
./scripts/run-headless-test.sh \
    --extension dist/gnome-minitaskbar@local.shell-extension.zip \
    tests/automation/phase6.js
```

Phase 4 coverage:

- one rendered button per eligible window, in stable-sequence order;
- actor order matching `WindowOrder` after append, close, drag reorder,
  overflow activation, and leftward expansion;
- focused `:checked` state following GNOME focus, and inactive items unmarked;
- windows on other workspaces remaining rendered;
- title and application/icon refresh propagation;
- panel height unchanged with items present;
- extension stylesheet loading (compact item padding);
- complete actor teardown on disable and correct re-render on re-enable.

Phase 5 coverage:

- focused pill with icon and title; only the focused item exposes its title;
- fixed viewport and pill width/height across short, long, and changed titles;
- marquee offset advancing over time with period equal to text width plus gap;
- edge fades present only for scrolling titles;
- marquee stopping and resetting when focus moves away;
- tooltip content, style, non-reactive placement below the panel, for focused
  and inactive windows;
- marquee timeout and tooltip teardown on disable, and restart on re-enable.

Phase 6 coverage:

- left-click minimizing the focused window and restoring it when minimized;
- activating an inactive window without maximizing it;
- maximized state preserved across click minimize/restore;
- right-click signal opening a menu anchored to the clicked button;
- state-dependent Minimize/Restore and Maximize/Unmaximize labels and actions;
- Close removing the window and its taskbar item;
- workspace submenu listing every workspace with exactly one dot on the
  window's workspace;
- moving an inactive window leaving the active workspace and focus unchanged;
- moving the focused window following it to the destination workspace;
- context menu actor destroyed on disable.

## Known limitations

- Actual pointer hover cannot be synthesized in the current headless automation
  environment. Hover setup is verified structurally (`reactive`,
  `track_hover`, `panel-button` class), and the tooltip is verified through its
  public show/hide methods.
- Actual pointer clicks and right-clicks cannot be synthesized either. The
  `St.Button::clicked` and `context-menu-requested` signals are emitted
  directly, exercising the same handlers that real pointer events reach; the
  event-delivery layer itself is not automated.
- Edge fades assume a solid panel background color sampled from the theme. A
  panel with a background image or a heavily translucent pill highlight may
  show slight mismatch at the faded edges; visual refinement is deferred.
- Destroying animated taskbar actors can produce non-fatal `St`/`Clutter`
  allocation criticals from the shell during teardown. They are a teardown race
  in the shell's layout queue, produce no JavaScript errors, and do not affect
  taskbar function. This is documented rather than worked around.
- No overflow menu, leftward expansion, drag-and-drop gesture, or coordinated
  animations are implemented yet; those are later phases.
