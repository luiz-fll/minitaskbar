# Source layout

Extension modules will live in this directory. The planned component
boundaries from `IMPLEMENTATION_PLAN.md` are:

- `WindowTracker`: discovers eligible windows and tracks lifecycle, focus,
  title, workspace, and application association events.
- `WindowOrder`: owns the authoritative ordered array of windows.
- `TaskbarLayout`: calculates available space, pill direction, and the
  main-taskbar/overflow split.
- `WindowButton`: renders and handles interaction for one window item.
- `FocusPill` / `WindowTitleMarquee`: renders the focused pill, clipping,
  marquee scrolling, and edge fading.
- `OverflowMenu`: displays windows that do not fit in the main taskbar.
- `WindowContextMenu`: provides window actions and workspace selection.

Phase 1 provides the entry point (`extension.js`), `metadata.json`, and
`taskbarIndicator.js` (the minimal panel placeholder in the left panel section).
Phase 2 adds `windowTracker.js` (`WindowTracker` and `WindowEntry`), which
discovers eligible windows and tracks lifecycle, focus, title, workspace,
window-state, and application-association changes. See
`docs/WINDOW_TRACKING.md`.
Phase 3 adds `windowOrder.js` (`WindowOrder`), the single authoritative ordered
array consumed by later taskbar, layout, and overflow components. See
`docs/WINDOW_ORDERING.md`.
Phase 4 adds `taskbar.js` (`Taskbar`, the container synced to `WindowOrder`) and
`windowButton.js` (`WindowButton`, one icon button per eligible window), plus
`stylesheet.css` for panel-native item styling. See
`docs/TASKBAR_RENDERING.md`.
Phase 5 adds `marqueeLabel.js` (`MarqueeLabel`, the clipped, edge-faded,
continuously scrolling title viewport) and extends `WindowButton` with the focus
pill and hover tooltip. See `docs/TASKBAR_RENDERING.md`.
Phase 6 adds `windowContextMenu.js` (`WindowContextMenu` and
`WorkspaceMenuItem`) and extends `WindowButton`/`Taskbar` with click actions and
the right-click context menu. See `docs/TASKBAR_RENDERING.md`.
Phase 7 adds `overflowMenu.js` (`OverflowMenu` and `OverflowWindowItem`) and
extends `Taskbar` with available-width calculation, item/overflow distribution,
and the overflow button. See `docs/TASKBAR_RENDERING.md`.
Phase 8 extends `Taskbar` and `WindowButton` with dynamic pill expansion,
focused-window priority, persistent leftward reordering, and geometry-driven
layout recalculation. See `docs/TASKBAR_RENDERING.md`.
Phase 9 adds `animations.js` (shared timings/easing) and extends `WindowButton`
and `Taskbar` with animated pill, open/close, displacement, and overflow
transitions. See `docs/TASKBAR_RENDERING.md`.
Pack the project with `--extra-source=src` so GNOME Shell can import these
modules.
