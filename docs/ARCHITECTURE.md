# Architecture

Last verified against GNOME Shell 51.2 and Mutter 51.2 on 2026-12-20.

## Overview

`MiniTaskbar` is a single GNOME Shell 51 extension written in GJS ES
modules. It is organized as a one-directional pipeline: Mutter/Shell state is
normalized into window entries, entries are ordered by one authoritative model,
and the taskbar renders that model and its overflow. Menus and interactions act
on the same model rather than on actors.

```
Meta.Display / Meta.WorkspaceManager / Shell.WindowTracker
                         │
                         ▼
                 WindowTracker ── WindowEntry model objects
                         │
                         ▼
                 WindowOrder ──── authoritative ordered array
                         │
             ┌───────────┴────────────┐
             ▼                        ▼
          Taskbar                 OverflowMenu
             │                        │
             ▼                        ▼
       WindowButton(s)         OverflowWindowItem(s)
             │
             ▼
       MarqueeLabel
```

The extension entry point owns the lifetime of the whole tree:

```
enable():  WindowTracker → WindowOrder → TaskbarIndicator(Taskbar)
disable(): TaskbarIndicator(Taskbar) → WindowOrder → WindowTracker
```

Dependents are always destroyed before their inputs.

## Modules

| Module | Responsibility |
|---|---|
| `extension.js` | Extension lifecycle, dependency-ordered construction and rollback, panel registration |
| `src/windowTracker.js` | Discovers eligible windows, tracks lifecycle/state/app changes, defines eligibility |
| `src/windowOrder.js` | Owns the single authoritative ordered array and its ordering operations |
| `src/taskbarIndicator.js` | Panel button hosting the taskbar; derives panel icon size; owns taskbar teardown |
| `src/taskbar.js` | Renders ordered items, computes available width and the main/overflow split, pill expansion, drag state, context menu ownership |
| `src/windowButton.js` | One window item: icon, pill/title, tooltip, click, right-click, drag source |
| `src/marqueeLabel.js` | Clipped single-line title drawing with continuous marquee and alpha edge fading |
| `src/overflowMenu.js` | Overflow popup and rows (icon, marquee title, close, activation) |
| `src/windowContextMenu.js` | Right-click window menu and workspace list |
| `src/animations.js` | Shared animation durations and easing |

Development-only files live outside `src/`: `scripts/`, `tests/`, `docs/`, and
the specification/plan documents.

## Window tracking and filtering

`WindowTracker` is documented in `docs/WINDOW_TRACKING.md`. In short:

- Discovery uses `Meta.Display.list_all_windows()` (never `get_tab_list()`,
  which is MRU order).
- New windows are watched from `window-created`; their first eligibility
  evaluation is deferred to idle because Wayland properties may not be set yet.
- Tracked state includes title, focus, workspace (object and index),
  all-workspaces, minimized, maximized, and `Shell.App` association
  (object/id/name/icon).
- A `Meta.Window` is eligible when it is not override-redirect, has type
  `NORMAL`/`DIALOG`/`MODAL_DIALOG`, is not skip-taskbar, and is not an attached
  dialog or (for dialogs) a transient child. Application responsiveness is not
  part of eligibility.
- Focus comes from `Meta.Display.focus_window`; the extension never implements
  its own focus policy. A focused transient dialog is resolved to its eligible
  taskbar ancestor, mirroring `Shell.WindowTracker`'s focus-app behavior.

`WindowEntry` objects are live tracker-owned snapshots. Consumers treat them
as read-only.

## Localization

Standard window-management labels in the context menu come from GNOME Shell's
gettext domain (`gettext.domain('gnome-shell')`), using the exact msgids of the
Shell's own window menu rather than duplicating translations:

| Action | Shell msgid |
|---|---|
| Minimize | `Hide` |
| Restore / Unmaximize | `Restore` |
| Maximize | `Maximize` |
| Close | `Close` |

Workspace rows are listed directly in the context menu after a separator. They
reuse Mutter's generated workspace name:

| Item | Mutter msgid |
|---|---|
| Workspace name | `Workspace %d` |

Mutter's `Workspace %d` is the name Mutter generates for unnamed workspaces
(`src/core/prefs.c`); it is not a keyboard-shortcut description. GNOME Shell has
no workspace-number msgid.

Extension-specific strings (overflow labels and similar) keep using the
extension's own gettext domain. English remains the automatic fallback when a
catalog or entry is missing. No extension `.po` files duplicate strings already
provided by the Shell or Mutter domains.

## Authoritative ordering

`WindowOrder` is documented in `docs/WINDOW_ORDERING.md`. Key invariants:

- Exactly one ordered array exists; the main taskbar and overflow both derive
  from it. There is no separate visual order.
- Initial order is seeded once by `Meta.Window.get_stable_sequence()`
  ascending (id tie-break). It is never globally re-sorted afterward.
- New eligible windows append; removed windows are spliced out; remaining
  entries shift.
- Focus changes do not reorder by themselves, except for the persistent
  leftward-expansion operation.
- `moveToFront()` implements overflow activation; `moveToIndex()` implements
  pointer drag reordering.
- `displaceForLeftExpansion(focusedId, k)` moves the focused entry ahead of up
  to `k` immediately preceding entries and appends those displaced entries
  behind the remaining sequence, preserving their relative order.
- Explicit ordering changes are persisted in the extension's GSettings schema
  (`window-order`, type `as`) and restored on enable, because GNOME Shell
  disables ordinary extensions while the session is locked. Stale ids are
  ignored.

For `A B C D` with `C` focused:

| Displaced | Result |
|---|---|
| 1 (`B`) | `A C D B` |
| 2 (`A B`) | `C D A B` |

The taskbar computes `k` from the space needed for the expanded pill and calls
the model; the reorder is permanent after the pill retracts.

## Layout and distribution

`Taskbar` computes the maximum width available to it from the panel's left
section cap (half the panel minus the center section, as in
`js/ui/panel.js`), minus other visible left-box items. The cap, not the current
left-box allocation, is used so items can return from overflow when space
frees.

Distribution:

1. Measure item widths. Focused items use their fixed expanded composition;
   non-focused items use their compact composition.
2. If everything fits, show all items and remove the overflow button.
3. Otherwise reserve the overflow button width, keep the longest fitting
   authoritative prefix in the taskbar, and put the suffix in overflow.
4. If the focused pill would land in overflow, displace preceding items until
   it fits (leftward expansion), then redistribute.
5. Recompute on order changes, focus changes, panel/left-box allocation
   changes, and monitor changes, coalesced through one idle callback. Updates
   are deferred while animations or a drag are active.

The main taskbar is always an authoritative prefix and overflow its suffix.
During a drag the visible set is frozen, so windows cannot move between the two.

## Rendering and animation

- `WindowButton` is an `St.Button` using the panel `panel-button` style. The
  focused state uses the theme's native `:checked` inset highlight; the outer
  indicator has no hover highlight of its own.
- The focused item shows a fixed-width title viewport (`4 × iconSize`).
  `MarqueeLabel` is an `St.DrawingArea` that draws two text copies one period
  (`textWidth + gap`) apart with Cairo/Pango and masks them with a horizontal
  alpha gradient. The alpha fade is background-independent (panel, pill, and
  transparent overview panel).
- Animations (`src/animations.js`) cover pill expansion/retraction, window
  open (scale/fade, then pill) and close (pill retract, then shrink as a UI
  group overlay), FLIP-style displacement for reordering/removal/overflow, and
  overflow button appearance. Generation counters and settled signals prevent
  stale callbacks; teardown removes all transitions and destroys overlays.

## Interaction

- Left click: minimize the focused, non-minimized window; otherwise unminimize
  if needed and activate via `Main.activateWindow()` (workspace-aware).
- Right click: context menu with minimize/restore, maximize/unmaximize, close,
  and move-to-workspace (dot marks the window workspace). Moving an inactive
  window leaves the active workspace and focus unchanged; moving the focused
  window follows it.
- Drag: primary-button `Clutter.PanGesture`; the item follows the pointer with
  a grabbing cursor while the model is updated continuously; overflow is
  frozen; cancellation restores the original sequence.
- Overflow: click or right click activates and moves the window to the front;
  the X button closes it with an animated row collapse.
- Tooltip: hover-delayed `dash-label` label in the chrome layer showing the
  full title below the panel, suppressed during drags.

## Panel integration

- `TaskbarIndicator` extends `PanelMenu.Button` and is registered with
  `Main.panel.addToStatusArea(TASKBAR_ROLE, indicator, position, 'left')`.
- `position` is derived from the configured session-mode left items: directly
  after `activities` when present, otherwise at the end of the left section.
- The outer indicator is only a container (`track_hover: false`, no focus,
  borderless, zero horizontal padding in `stylesheet.css`). Window items inside
  it own the visible hover pills.
- No private panel properties are used. The only panel-tree traversal reads
  public children (left/center boxes by their stable actor names, and the
  Activities container) to measure available width.
- Menus are standard `PopupMenu.PopupMenu` instances registered with
  `Main.panel.menuManager`; tooltips use the chrome layer; activation uses
  `Main.activateWindow()`.
- `stylesheet.css` is loaded automatically by the shell's extension system.

## Isolated testing

See `docs/ENVIRONMENT.md` for full details. Summary:

- Host GNOME session is never used or modified.
- This is session/configuration isolation, not a security sandbox: processes run
  as the same Linux user with that user's permissions, the host filesystem is
  readable, and no network namespace is unshared in the Devkit environment.
- Automated tests run in a headless GNOME Shell (`gnome-shell-test-tool`)
  inside `dbus-run-session`, with a temporary `HOME`, private
  `XDG_RUNTIME_DIR`, keyfile GSettings backend, and cleanup on exit, via
  `scripts/run-headless-test.sh`.
- Interactive inspection uses the nested Mutter Devkit under bubblewrap
  (`--ro-bind / /`, no `--unshare-net`, host Wayland socket intentionally
  symlinked for the viewer) with private session/system D-Bus and PipeWire, via
  `scripts/run-devkit-shell.sh`.
- Real test windows are GTK4 Wayland clients spawned inside the isolated
  session (`tests/support/test-window.js`).
- `tests/automation/phase1.js` … `phase10.js` cover lifecycle, tracking,
  ordering, rendering, pill/marquee, interaction, overflow, dynamic layout,
  animations, and robustness.

## Known limitations

- Pointer event delivery (hover, clicks, real drag) cannot be synthesized in the
  headless harness; tests emit the same signals the gestures reach.
- Animation smoothness and visual appearance require interactive inspection.
- Monitor hotplug is wired through `monitors-changed` but unverified in the
  headless environment.
- Drag targeting is RTL-aware; full RTL visual layout could not be verified in the headless compositor.
- Rare non-fatal St/Clutter teardown allocation messages from destroying
  animated actors are a shell layout-queue race, not JavaScript errors.
- The extension UUID is `minitaskbar@luiz-fll.github.io`.
- GitHub Pages deployment requires the repository's Pages source to be set to
  GitHub Actions (a manual repository setting).
- Items moving into overflow are hidden immediately; surrounding displacement
  and the overflow button animate.

## Documentation index

| Document | Contents |
|---|---|
| `README.md` | Project overview, status, structure, testing, release |
| `SPECIFICATION.md` | Functional source of truth |
| `IMPLEMENTATION_PLAN.md` | Phased roadmap and completion state |
| `docs/ARCHITECTURE.md` | This document |
| `docs/WINDOW_TRACKING.md` | Filtering policy, tracker API/events, limitations |
| `docs/WINDOW_ORDERING.md` | Authoritative ordering model and operations |
| `docs/TASKBAR_RENDERING.md` | Rendering, pill/marquee, interaction, overflow, animations, tests |
| `docs/ENVIRONMENT.md` | Verified isolated test environments and limitations |
| `docs/RELEASE.md` | Packaging, verification, and release checklist |
| `docs/api/index.html` | Generated JSDoc API reference (gitignored, not shipped) |
