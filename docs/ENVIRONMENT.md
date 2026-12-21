# Development and test environment

Last verified: 2026-12-19.

## Target platform and installed versions

Observed on the development host (Fedora Linux 45 Workstation):

| Component | Version |
|---|---|
| GNOME Shell | 51.2 |
| Mutter | 51.2 |
| GJS | 1.90.2 |
| GIR typelibs | `Meta-51`, `Clutter-51`, `St-51`, `Shell-51`, `Cogl-51`, `MetaTest-51`, `Mtk-51` |
| Test/monitor tool | `/usr/bin/gnome-shell-test-tool` (GNOME Shell 51.2) |
| Extensions tool | `/usr/bin/gnome-extensions` |
| Devkit viewer | `mutter-devkit` 51.2 (`/usr/libexec/mutter-devkit`) |

The target platform in `SPECIFICATION.md` is GNOME Shell 51, which matches the
installed shell.

## Safety rules

The host's active GNOME session must never be used for testing. Do not restart
the host shell, enable/disable extensions in it, install development extension
builds into it, or manipulate its windows, workspaces, panel, or settings.

All commands below are designed to isolate session and configuration state.
They are **not** security sandboxes: they run as the same Linux user with that
user's permissions, the host filesystem is generally readable, and network
access is not isolated. They are development conveniences, not protection
against malicious extension code.

## Verified isolated environment: headless GNOME Shell automation

GNOME Shell ships `gnome-shell-test-tool`, which can start GNOME Shell as a
headless Wayland compositor with a virtual monitor. The test tool creates
temporary `XDG_DATA_HOME`, `XDG_CONFIG_HOME`, and `XDG_CACHE_HOME` directories,
installs an optional extension package into the temporary data directory, and
uses the keyfile GSettings backend.

`scripts/run-headless-test.sh` wraps it with additional session isolation:

- A new private D-Bus session via `dbus-run-session`.
- A temporary `HOME`.
- A private, mode-0700 `XDG_RUNTIME_DIR` (for the Wayland socket and runtime
  files).
- Automatic cleanup of temporary directories.

This separates the test shell's D-Bus bus, home directory, settings, and runtime
state from the host session. It does not restrict the process further: it runs
as the same user, can read host files, and uses the host network namespace.

Run the environment smoke test:

```sh
./scripts/run-headless-test.sh tests/automation/smoke.js
```

The smoke script checks that the top panel, `Meta.Display`, and a usable
primary monitor exist, waits for shell leisure, and exits cleanly.

This environment was verified during Phase 0. The headless shell started,
registered a 1280x720 virtual monitor, loaded the automation script, and exited
with status 0.

Pack the extension and pass it to the same wrapper:

```sh
gnome-extensions pack -f -o dist --extra-source=src .
./scripts/run-headless-test.sh \
    --extension dist/minitaskbar@luiz-fll.github.io.shell-extension.zip \
    tests/automation/<script>.js
```

The Phase 1 lifecycle test enables the extension, checks the taskbar
placeholder's position in the left panel section, disables and re-enables the
extension several times, verifies that the indicator actor and menu entry are
destroyed on disable, and checks that the panel height is unchanged.

The Phase 2 tracking test (`tests/automation/phase2.js`) uses
`tests/support/test-window.js`, a small GJS/GTK4 Wayland client spawned inside
the isolated headless session, to create real windows, change titles, create a
transient dialog, and close windows. It verifies existing/new window discovery,
destruction, titles, applications/icons, focus, workspace and all-workspaces
tracking, workspace reorder updates, eligibility filtering, dynamic
skip-taskbar/window-type transitions, focus on excluded dialogs, deduplication,
and teardown across disable/re-enable cycles. The test clients connect only to
the headless shell's private Wayland display and are terminated before the test
exits. See `docs/WINDOW_TRACKING.md` for the policy and API.

The Phase 3 ordering test (`tests/automation/phase3.js`) uses the same isolated
client to verify authoritative initial ordering by stable sequence, append and
remove behavior, focus preservation, overflow-to-front activation, drag
reordering, and persistent leftward pill-expansion displacement, plus teardown
and fresh re-seeding on re-enable. See `docs/WINDOW_ORDERING.md`.

The Phase 4 rendering test (`tests/automation/phase4.js`) verifies that the
taskbar renders one icon button per eligible window in authoritative order,
keeps the panel height unchanged, reflects focus through the panel `:checked`
state, appends/removes/reorders actors with the order model, keeps windows from
other workspaces visible, follows title changes, recreates icon actors on
application/icon refresh, loads the extension stylesheet, and tears every actor
down on disable. Pointer hover cannot be exercised headlessly; the test verifies
the native `panel-button` hover setup structurally. See
`docs/TASKBAR_RENDERING.md`.

The Phase 5 pill/title test (`tests/automation/phase5.js`) verifies the focused
pill, fixed viewport and pill dimensions across short, long, and changing titles,
continuous marquee offset advancement with a repetition gap, edge fades,
marquee stop on focus loss, the below-panel full-title tooltip for focused and
inactive windows, reuse of one persistent tooltip actor, and teardown of the
marquee timeline and tooltip actor on disable (including C-side destruction).
See `docs/TASKBAR_RENDERING.md`.

The Phase 6 interaction test (`tests/automation/phase6.js`) verifies left-click
minimization of the focused window, restore and activation of minimized and
inactive windows, preserved maximized state, context-menu labels and actions
for minimize/restore, maximize/unmaximize, and close, the workspace list's
per-workspace dot indicator, workspace movement semantics (following only a
focused window), drag-and-drop reordering through the pointer-drag signal path
(including cancellation and teardown mid-drag), closing an unresponsive but
managed window, stale-menu safety after unmanage, keyboard context menus, and
menu teardown on disable. See `docs/TASKBAR_RENDERING.md`.

The Phase 7 overflow test (`tests/automation/phase7.js`) spawns twelve real
windows and verifies available-width measurement, the overflow button appearing
only when needed, the main/overflow split matching the authoritative order,
width accounting including the overflow button, overflow menu contents
(icon/title/marquee/close), live menu reordering, activation moving a window to
the front, animated removal after closing, teardown with an open menu, and the
overflow disappearing once enough windows close. See
`docs/TASKBAR_RENDERING.md`.

The Phase 8 dynamic-layout test (`tests/automation/phase8.js`) verifies that
overflow items return to the taskbar when window width is freed, leftward pill
expansion for an overflowed focused window with a single persistent
displacement (relative order preserved), rightward expansion without reordering
for a front pill, a newly focused window coming first while overflowed, repeated
focus changes while overflow is present, and manual reordering recalculating the
layout. See `docs/TASKBAR_RENDERING.md`.

The Phase 9 animation test (`tests/automation/phase9.js`) verifies animated pill
expansion/retraction, convergence after rapid focus changes with no lingering
transitions, icon growth on open followed by pill expansion, overlay shrink
animation on close with bookkeeping cleared, animated displacement on reorder,
overflow button transition in and out, and teardown during an active animation.
See `docs/TASKBAR_RENDERING.md`.

The Phase 10 robustness test (`tests/automation/phase10.js`) verifies
same-application and different-application windows, multiple workspaces and
sticky windows, minimized/maximized states, long dynamic titles, rapid window
opening/closing, available panel width changes, and five repeated
enable/disable reload cycles. Each cycle checks that buttons, menus, panel
children, and UI-group actors return to baseline, and the final teardown checks
that no signals reach destroyed objects. Monitor configuration changes remain
unverified in the headless harness. See `docs/TASKBAR_RENDERING.md`.

### Known limitations and noise

- The wrapper uses the test tool's default 1280x720 virtual monitor unless
  `--hotplug` is given.
- Test scripts run inside the shell process through GNOME Shell's automation
  scripting facility (`--automation-script`, `resource:///org/gnome/shell/ui/scripting.js`).
  Real-pointer input, screenshots, and visual inspection may require additional
  test infrastructure or an interactive nested shell.
- The headless session logs harmless messages from isolated desktop services
  (portals, IBus, accessibility bus, and missing host background images). These
  do not prevent startup or clean exit; treat only extension/shell errors as
  failures.
- The taskbar items and interactions are covered by the phase tests; visual
  checks require the interactive devkit environment.
- Wayland test windows are spawned with `GDK_BACKEND=wayland` and
  `GTK_A11Y=none` inside the headless session. They are ordinary managed
  windows in that isolated compositor and are killed by the test's cleanup
  handlers.

## Verified isolated environment: interactive GNOME Shell devkit

`mutter-devkit` 51.2 is installed and provides the GNOME 49+ nested-shell
workflow: `gnome-shell --devkit --wayland`. The raw command is not run directly
because it would use the host user's configuration and runtime directories.

`scripts/run-devkit-shell.sh` runs the nested shell under bubblewrap. This is
**session/configuration isolation, not a security sandbox**: it is not designed
to contain untrusted code.

- Read-only bind of the host filesystem (`--ro-bind / /`). Host file contents
  remain readable; the bind only prevents writes outside the temporary
  directory created for the run (which is mounted writable and removed on
  exit).
- The process runs as the same Linux user, so that user's file permissions
  still apply to anything reachable inside the mount namespace.
- Private session D-Bus via `dbus-run-session`.
- Private system D-Bus inside the bubblewrap environment: `/run/dbus` is
  replaced with a tmpfs, and a private `dbus-daemon` is started on
  `/run/dbus/system_bus_socket`. GNOME Shell requires a system bus during
  startup, but host system services (logind, GDM, Polkit, UPower, ...) are not
  reachable.
- Temporary `HOME`, `XDG_DATA_HOME`, `XDG_CONFIG_HOME`, `XDG_CACHE_HOME`,
  `XDG_STATE_HOME`, and a private mode-0700 `XDG_RUNTIME_DIR`.
- Private PipeWire daemon inside the environment, so the host PipeWire instance
  is not used.
- Private `/dev/shm`, new `/proc` mount, and private PID and IPC namespaces.
- No network namespace is unshared (`--unshare-net` is not passed), so host
  networking is available.
- Host `DISPLAY` is removed and the nested shell runs with `--no-x11`.
- Inside the private runtime directory, the host Wayland display socket is
  intentionally symlinked in so `mutter-devkit` can open its viewer window on
  the host desktop. This also means that socket is reachable from inside the
  nested environment.
- The process group is terminated and all temporary files are removed when the
  viewer closes or the wrapper receives a signal.

Start the interactive isolated shell:

```sh
./scripts/run-devkit-shell.sh
```

To install and enable an extension package inside the isolated shell:

```sh
gnome-extensions pack -f -o dist --extra-source=src .
./scripts/run-devkit-shell.sh \
    --extension dist/minitaskbar@luiz-fll.github.io.shell-extension.zip
```

The extension is unpacked into the temporary `XDG_DATA_HOME`, and
`org.gnome.shell enabled-extensions` is written to the temporary keyfile
GSettings backend. The host's installed extensions and settings are untouched.

### Limitations of the devkit environment

- The devkit viewer window is an ordinary application window on the host
  Wayland desktop; it does not control or modify existing host windows,
  workspaces, panel, or settings.
- Closing the viewer window exits the nested shell. Ctrl+C in the wrapper
  terminal also cleans up the nested shell, viewer, PipeWire, D-Bus, and
  temporary state.
- The nested shell runs without Xwayland (`--no-x11`), so X11-only test
  applications cannot be launched inside it. Wayland test applications or
  shell automation can be used instead.
- The headless test wrapper remains the preferred environment for automated
  tests. The devkit wrapper is for interactive visual inspection and manual
  verification.
- Isolated desktop services may still log harmless warnings (portals, IBus,
  accessibility bus, unavailable login1/Polkit/GDM services on the private
  system bus, missing host background images, portal FUSE mount conflicts).
  In particular, GNOME Shell logs a non-fatal warning that the session state
  machine cannot start without logind. The shell UI still starts, extensions
  load, and the devkit viewer launches. Treat only extension/shell errors as
  failures.
- The wrapper was verified with a temporary test extension: the nested shell
  started, `mutter-devkit` launched, the extension's `enable()` ran, and
  stopping the wrapper with `SIGTERM` removed the nested shell, viewer, D-Bus
  daemons, PipeWire, and temporary directories. The host shell process and
  logged-in sessions remained unchanged.
- The devkit viewer window appears as a normal window on the host desktop but
  is not automatically positioned or controlled by the wrapper.

## Research references consulted

- GNOME Shell `docs/building-and-running.md`
- GJS Guide: Creating an Extension, Debugging Extensions (nested shell and
  logging guidance)
- `IMPLEMENTATION_PLAN.md` sections 2, 4, and 7
