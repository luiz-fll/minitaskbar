# Window discovery, tracking, and eligibility

Last verified against GNOME Shell 51.2 and Mutter 51.2 on 2026-12-20.

## Purpose

`WindowTracker` (`src/windowTracker.js`) maintains the taskbar-independent
model of every eligible open window. It does not render actors, decide visual
layout, or maintain the authoritative taskbar order; those concerns belong to
later phases. The extension creates one tracker in `enable()`, exposes it as
`extension.windowTracker` while active, and destroys it in `disable()`.

## GNOME Shell 51 APIs used

| Concern | API |
|---|---|
| Initial discovery | `Meta.Display.list_all_windows()` |
| Window creation | `Meta.Display::window-created` |
| Window destruction | `Meta.Window::unmanaged` |
| Focus state | `Meta.Display::notify::focus-window` and `Meta.Display.focus_window` |
| Title changes | `Meta.Window::notify::title` |
| Eligibility changes | `Meta.Window::notify::skip-taskbar`, `notify::window-type` |
| Workspace changes | `Meta.Window::workspace-changed`, `notify::on-all-workspaces` |
| Workspace list / active workspace | `Meta.WorkspaceManager` `notify::n-workspaces`, `workspaces-reordered`, `active-workspace-changed` |
| Minimized / maximized state | `Meta.Window::notify::minimized`, `notify::maximized-horizontally`, `notify::maximized-vertically` |
| Application association | `Shell.WindowTracker.get_default().get_window_app(window)` and `tracked-windows-changed` |
| Application icon | `Shell.App.get_icon()`, `Shell.App.create_icon_texture()`; fallback `Gio.ThemedIcon('application-x-executable')` |

`Meta.Display.get_tab_list()` is intentionally not used for discovery or
order: its documented ordering is most-recently-used, not taskbar order.
`WindowOrder` (`src/windowOrder.js`) is the authoritative taskbar ordering
model; see `docs/WINDOW_ORDERING.md`.

### Discovery details

- Initial discovery enumerates `global.display.list_all_windows()`, which
  includes managed windows on every workspace and windows pinned to all
  workspaces.
- New windows are watched from `window-created`. Immediately attaching signals
  avoids missing later property changes, while the initial eligibility check
  is deferred to an idle callback because Wayland properties such as window
  type, skip-taskbar, transient parent, and title may not be set yet when
  `window-created` is emitted. A pending evaluation is cancelled if the window
  is destroyed or the tracker is destroyed first.
- Windows that are not currently eligible are still watched (unless they are
  override-redirect) until they are unmanaged, so later `skip-taskbar` or
  `window-type` changes can make them eligible. Signal handlers for all watched
  windows are disconnected in `destroy()`.

## Eligibility policy

A `Meta.Window` is eligible when all of the following are true:

1. It is not override-redirect (`is_override_redirect()` is false).
2. Its type is `NORMAL`, `DIALOG`, or `MODAL_DIALOG`.
   All other types are excluded: `DESKTOP`, `DOCK`, `TOOLBAR`, `MENU`,
   `UTILITY`, `SPLASHSCREEN`, `DROPDOWN_MENU`, `POPUP_MENU`, `TOOLTIP`,
   `NOTIFICATION`, `COMBO`, `DND`, and `OVERRIDE_OTHER`.
3. `is_skip_taskbar()` is false. This honors WM/NET_WM skip-taskbar hints,
   Shell's `hide_from_window_list()`, and Mutter's own forced skip rules
   (including dialogs that have a transient parent and internal shell windows
   marked to be hidden from the window list).
4. It is not an attached dialog (`is_attached_dialog()` is false).
5. If it is a `DIALOG` or `MODAL_DIALOG`, it has no transient parent. Mutter
   already marks transient dialogs skip-taskbar; this explicit check keeps the
   policy clear and independent of feature-recalculation timing. Standalone
   dialogs without a transient parent remain eligible when not skip-taskbar.

Application responsiveness (`Meta.Window`'s `is-alive` state) is deliberately
**not** part of eligibility. Mutter clears it when a client does not answer a
ping, and the native window menu only uses it to offer a force-close dialog. A
frozen application is still a managed window and stays in the taskbar;
managedness is tracked through `Meta.Window::unmanaged`.

Eligibility is independent of workspace. Initial discovery, new-window
tracking, and extension re-enable all include windows on other workspaces and
windows pinned to all workspaces.

### Policy decisions and limitations

- Standalone `DIALOG` and `MODAL_DIALOG` windows without a transient parent
  remain eligible when not skip-taskbar, matching Mutter and GNOME Shell. A
  dialog with a transient parent is excluded.
- Transient `NORMAL` windows are eligible if Mutter does not mark them
  skip-taskbar; the policy does not treat a transient parent alone as making a
  `NORMAL` window ineligible.
- If GNOME focuses an excluded window (such as a transient dialog), the
  tracker walks `get_transient_for()` until it finds an eligible ancestor, so
  the taskbar parent stays the focused item. This mirrors
  `Shell.WindowTracker`'s focus-app resolution. If no eligible ancestor exists,
  `focusedEntry` is `null`; focus is never synthesized onto an unrelated entry.
- `focusedWindow` always reports Mutter's raw focus window (which may be the
  excluded dialog), while `focusedEntry` reports the resolved eligible item.
- `meta_window_set_transient_for()` has no dedicated GObject property signal
  in Mutter 51 and does not itself trigger a skip-taskbar notification.
  Normal construction sets transient relationships before eligibility is
  evaluated; a later dynamic transient-parent change without an accompanying
  skip-taskbar or window-type change is a known API limitation. Focus is
  reconciled whenever skip-taskbar or window-type does change.

### Rationale

- Override-redirect windows are not managed toplevel windows (menus, drag
  icons, internal shell surfaces).
- Non-normal/dialog types such as docks, desktop windows, utilities, menus,
  tooltips, and notifications are not taskbar windows.
- Transient dialogs belong to their parent window; the parent remains the
  taskbar item.
- Relying on `is_skip_taskbar()` matches GNOME Shell's own window-list
  semantics and includes internal shell windows that request exclusion.

## Model

`WindowEntry` is a plain model snapshot/object for one eligible window:

| Member | Meaning |
|---|---|
| `window` | The underlying `Meta.Window` |
| `id` | `Meta.Window.get_id()` (stable while the window is alive) |
| `stableSequence` | `Meta.Window.get_stable_sequence()` |
| `title` | Current window title (`''` if Mutter reports no title) |
| `app`, `appId`, `appName` | Associated `Shell.App` and its id/name, refreshed on `tracked-windows-changed` |
| `icon` | Application `GIcon`, or the fallback `application-x-executable` themed icon |
| `createIconTexture(size)` | Creates a `Shell.App` icon actor or a fallback `St.Icon` owned by the caller |
| `workspace` | Cached containing `Meta.Workspace`, or `null` when on all workspaces |
| `workspaceIndex` | Cached workspace index, or `-1` when on all workspaces |
| `onAllWorkspaces` | Whether the window is pinned to all workspaces |
| `focused` | Whether this entry is the tracked focused window |
| `minimized` | Current minimized state |
| `maximized` | Whether the window is currently maximized |

Focus is derived from `Meta.Display.focus_window` and its
`notify::focus-window` signal; the tracker never chooses focus itself. If
GNOME focuses an excluded window (for example a transient dialog), the tracker
resolves the transient chain to its eligible ancestor, so the parent entry
remains focused. `focusedWindow` still exposes the raw focus window. After a
focused window closes, the tracker clears its focus and then follows the next
focus notification GNOME emits.

Workspace state is cached as both the `Meta.Workspace` object and its index.
`window-changed(workspace)` is emitted when either the workspace object or its
index changes. This covers workspace reorders, where the same workspace object
receives a new index, as well as moves to a different workspace that happens to
share the previous index. The tracker refreshes all entries on
`notify::n-workspaces` and `workspaces-reordered` and emits
`workspaces-changed()` for workspace list changes.

Application state is cached as the `Shell.App` object, id, name, and `GIcon`.
`tracked-windows-changed` is coalesced through one idle pass because GNOME
Shell also emits it on title changes. `window-changed(app)` is emitted when the
app object identity, id, name, or icon identity changes, including a new
`Shell.App` object with the same id. Visual consumers must recreate or rebind
icon actors on that event since a `Shell.App.create_icon_texture()` actor stays
bound to the app object from which it was created.

## WindowTracker API

Getters:

- `active` — whether the tracker is currently started.
- `entries` — `WindowEntry[]` in discovery order (not taskbar order).
- `windowCount` — number of tracked entries.
- `focusedEntry` — currently focused tracked entry (resolving focused transient dialogs to their eligible ancestor), or `null`.
- `focusedWindow` — raw `Meta.Display.focus_window` while active, or `null`.
- `workspaces`, `workspaceCount`, `activeWorkspace`,
  `activeWorkspaceIndex` — current workspace state from
  `global.workspace_manager`.
- `getEntry(window)` — entry for a `Meta.Window`, or `null`.
- `getEntryById(id)` — entry for a Meta window id, or `null`.

Events (the tracker extends GNOME Shell's `EventEmitter`):

- `window-added(entry)` — a newly eligible window was added.
- `window-removed(entry)` — a window was destroyed or became ineligible.
- `window-changed(entry, property)` — property is one of `title`, `app`,
  `workspace`, `on-all-workspaces`, `focused`, `minimized`, `maximized`. `app`
  also covers icon changes; `workspace` also covers workspace index changes.
- `focused-window-changed(newEntry, oldEntry)` — GNOME focus moved between
  tracked entries (either side may be `null`).

Entries are live tracker-owned model objects. Consumers must treat them and the
array returned by `entries` as read-only snapshots of current state.
- `workspaces-changed()` — workspace count or ordering changed.
- `active-workspace-changed(workspace)` — active workspace changed.

### Identity, deduplication, and teardown

- Internal maps are keyed by `Meta.Window.get_id()`, so duplicate discovery or
  GObject wrapper re-creation cannot create duplicate entries or duplicate
  window handlers.
- `destroy()` is idempotent and silent: it does not emit `window-removed` for
  each entry. It cancels pending idle evaluations and coalesced app refreshes,
  disconnects all display, workspace-manager, `Shell.WindowTracker`, and
  per-window signal handlers, clears entries/focus/workspace references, and
  clears tracker event listeners.
- Extension lifecycle destroys dependents before their inputs: the visual
  layer (once present), then `WindowOrder`, then `WindowTracker`. Extension
  `enable()` rolls back partial initialization on failure; `disable()` destroys
  the indicator, ordering model, and tracker and clears the exposed references.

## Tests

- `tests/support/test-window.js` — isolated GJS/GTK4 Wayland client used by
  the automation tests. It creates normal windows, optionally with a transient
  dialog (and a nested dialog inside it), and can rename the window when it
  receives `SIGUSR1`.
- `tests/automation/phase2.js` — run inside the isolated headless GNOME Shell:

```sh
gnome-extensions pack -f -o dist --extra-source=src .
./scripts/run-headless-test.sh \
    --extension dist/minitaskbar@luiz-fll.github.io.shell-extension.zip \
    tests/automation/phase2.js
```

The test covers:

- discovery of pre-existing windows when the extension is enabled;
- newly created windows and removal on window destruction;
- title updates and `window-changed(title)`;
- application association, icon retrieval, fallback icon actor creation, and
  coalesced simulated app-object/icon refresh with unchanged app id;
- focus tracking, minimization/restoration, maximization/unmaximization;
- moving windows to another workspace, workspace reorder index refresh, sticky
  windows, active workspace tracking, and rediscovery across workspaces;
- transient modal dialog filtering, focusing an excluded dialog (resolved to
  its taskbar parent), nested transient chains, a parent leaving/returning to
  the taskbar, and focus recovery after dialog closure;
- an unresponsive application (`is-alive` false) remaining eligible;
- dynamic `skip-taskbar` via `hide_from_window_list()` /
  `show_in_window_list()`, dynamic window type transitions (`UTILITY`,
  standalone `DIALOG`, standalone `MODAL_DIALOG`, `NORMAL`);
- duplicate-entry prevention across discovery, changes, and re-enable;
- closed focused-window transition following GNOME focus;
- complete teardown on disable (no events after disable, idempotent destroy,
  rediscovery on the next enable).

`tests/automation/phase3.js` covers the authoritative ordering model and is
described in `docs/WINDOW_ORDERING.md`.
