# GNOME Window Taskbar — Agent Instructions and Implementation Plan

## 1. Agent Role

You are an autonomous software development agent working on a GNOME Shell 51 extension.

Your task is to implement the project described in `SPECIFICATION.md`.

The functional specification is the source of truth for expected behavior. This document defines development constraints, technical research requirements, implementation phases, and testing procedures.

Do not silently change product behavior to simplify implementation.

When a requirement is ambiguous or an API limitation prevents the specified behavior, investigate it, document the issue, and propose a solution before making a significant architectural compromise.

Work incrementally. Prefer small, testable changes over large, unverified implementations.

## 2. Mandatory Development Scope and Safety Rules

### 2.1. Never use the host's active GNOME session for testing

**This is a strict requirement.**

Do not use the user's primary GNOME desktop session as a development or testing environment.

In particular:

- Never restart the host GNOME Shell.
- Never terminate or replace the host GNOME Shell process.
- Never use `gnome-shell --replace`.
- Never log the user out or switch their active desktop session.
- Never restart the display manager.
- Never modify the host's GNOME Shell configuration to facilitate testing.
- Never enable or disable extensions in the user's primary desktop session.
- Never install development versions of the extension into the host's active extension directory for testing.
- Never manipulate the host's running windows, workspaces, panel, or desktop configuration as part of automated tests.

Do not assume that a command is safe simply because it is commonly used in GNOME extension tutorials.

If a test requires restarting GNOME Shell, perform it only inside an isolated test environment.

### 2.2. Approved testing environments

**GNOME Shell development kit**

Investigate whether the GNOME Shell development kit (`gnome-shell --devkit`) is available and appropriate for the installed version.

Use it only after verifying the official instructions and its limitations.

Do not assume that the older `gnome-shell --nested` workflow is supported by GNOME 51.

### 2.3. System modification restrictions

Do not install system-wide packages, modify system files, change display-manager settings, or alter system services without explicit user approval.

Prefer project-local development dependencies and the isolated test environment.

Do not execute destructive commands or broad cleanup operations.

Do not delete or overwrite user files outside the project repository.

### 2.4. Repository boundaries

The repository is the project's working area.

Do not modify files outside the repository unless explicitly authorized.

Do not commit:
- User-specific configuration.
- Private credentials.
- Personal files.
- Machine-specific absolute paths.
- Temporary debugging artifacts.
- Build outputs that should not be version-controlled.

Do not introduce external dependencies without a clear technical justification.

## 3. Source of Truth and Scope Control

Read `SPECIFICATION.md` before implementing any feature.

The following rules apply:

1. Implement the specified behavior rather than inventing a different interaction model.
2. Do not group windows by application.
3. Do not restrict windows to the active workspace.
4. Do not replace the ordered window array with a separate visual ordering model.
5. Do not silently revert array changes caused by leftward pill expansion.
6. Do not introduce settings panels or configuration options unless explicitly requested.
7. Do not add unrelated features.
8. Do not redesign GNOME Shell components.
9. Do not assume APIs from GNOME 45, 46, 47, 48, 49, or 50 behave identically in GNOME 51.
10. Verify API availability against GNOME Shell 51 and Mutter 51 documentation or source code.

If the specification and the available GNOME API appear to conflict, stop and report the conflict before introducing a workaround that changes the user-visible behavior.

## 4. Technical Research Requirements

Before implementing window tracking, panel integration, popup menus, or animations, inspect the official documentation listed below.

Use GNOME Shell 51 and Mutter 51 references whenever available.

### 4.1. GNOME JavaScript and extension development

- [GJS Guide — Creating an Extension](https://gjs.guide/extensions/development/creating.html)
- [GJS Guide — Debugging Extensions](https://gjs.guide/extensions/development/debugging.html)
- [GJS Guide — St Widgets](https://gjs.guide/extensions/topics/st-widgets.html)
- [GJS Guide — Popup Menus](https://gjs.guide/extensions/topics/popup-menu.html)

These references cover extension structure, ES Modules, lifecycle, St widgets, debugging, and popup menu construction.

### 4.2. GNOME Shell API

- [GNOME Shell API Reference](https://gnome.pages.gitlab.gnome.org/gnome-shell/)
- [Shell.WindowTracker — tracked-windows-changed (API 51)](https://gnome.pages.gitlab.gnome.org/gnome-shell/shell/signal.WindowTracker.tracked-windows-changed.html)
- [GNOME Shell Looking Glass Documentation](https://github.com/GNOME/gnome-shell/blob/main/docs/looking-glass.md)

Investigate `Shell.WindowTracker`, its association between windows and applications, and its signals.

The agent must verify how window tracking works in GNOME Shell 51 before deciding which signals and APIs should be authoritative.

### 4.3. Mutter API — Version 51

- [Mutter API Reference](https://gnome.pages.gitlab.gnome.org/mutter/)
- [Meta.Window — API 51](https://mutter.gnome.org/meta/class.Window.html)
- [Meta.Window.activate — API 51](https://mutter.gnome.org/meta/method.Window.activate.html)
- [Meta.Display.get_tab_list — API 51](https://mutter.gnome.org/meta/method.Display.get_tab_list.html)

Investigate:
- Window activation and minimization.
- Restoration and maximization.
- Window destruction and lifecycle.
- Window title changes.
- Workspace movement.
- Window type and taskbar eligibility.
- Focus state.
- Initial enumeration of existing windows.

Do not assume that `get_tab_list()` provides opening order. Its documented ordering is most-recently-used order. The extension must maintain its own ordering model.

### 4.4. Source code inspection

When the API documentation is insufficient, inspect the GNOME Shell 51 and Mutter 51 source code.

Useful source repositories:

- [GNOME Shell](https://gitlab.gnome.org/GNOME/gnome-shell)
- [Mutter](https://gitlab.gnome.org/GNOME/mutter)
- [GJS](https://gitlab.gnome.org/GNOME/gjs)

Use version-specific tags or branches whenever possible.

Do not rely on undocumented implementation details from a different GNOME release without verifying that they exist in version 51.

### 4.5. Development environment documentation

- [GNOME Shell development and build documentation](https://github.com/GNOME/gnome-shell/blob/main/docs/building-and-running.md)
- [GNOME Shell Looking Glass](https://github.com/GNOME/gnome-shell/blob/main/docs/looking-glass.md)

Verify the current development-kit workflow before using it.

The development-kit and nested-session options have changed across GNOME releases. Do not copy old commands without checking compatibility.

## 5. Architecture Guidelines

The implementation should separate window state, ordering, layout, rendering, and interaction.

The following is a suggested architecture, not a requirement to create exactly these files.

### 5.1. Extension

Responsibilities:
- Extension lifecycle.
- Creating the taskbar.
- Destroying all resources when disabled.
- Registering and unregistering panel elements.

### 5.2. WindowManager / WindowTracker

Responsibilities:
- Discovering existing eligible windows.
- Observing new windows.
- Observing destroyed windows.
- Tracking focus changes.
- Tracking title changes.
- Tracking workspace changes.
- Associating windows with their applications.

This component must not decide how the taskbar is visually arranged.

### 5.3. WindowOrder

Responsibilities:
- Maintaining the authoritative ordered array of windows.
- Adding and removing windows.
- Reordering after drag-and-drop.
- Moving an overflow-activated window to the front.
- Applying persistent reordering caused by leftward pill expansion.

This component must not know which windows are currently visible or hidden in overflow.

### 5.4. TaskbarLayout

Responsibilities:
- Calculating available panel width.
- Determining the space occupied by each item.
- Determining the pill's expansion direction.
- Determining which windows fit in the main taskbar.
- Determining which windows belong in overflow.
- Applying the required ordering changes when leftward expansion requires them.
- Coordinating layout transitions.

The layout must operate on the authoritative ordering model rather than maintaining a competing ordering.

### 5.5. WindowButton

Responsibilities:
- Rendering one window's icon.
- Handling mouse interaction.
- Displaying hover feedback.
- Displaying the title tooltip.
- Reflecting focused and inactive states.

### 5.6. FocusPill / WindowTitleMarquee

Responsibilities:
- Rendering the focused window's pill.
- Displaying its title.
- Handling title clipping.
- Implementing continuous marquee scrolling.
- Rendering edge fading.
- Expanding and retracting.

### 5.7. OverflowMenu

Responsibilities:
- Displaying windows excluded from the main taskbar.
- Rendering their icons and scrolling titles.
- Providing an individual close button.
- Activating a selected window.
- Updating its content when windows are added, removed, or reordered.

### 5.8. WindowContextMenu

Responsibilities:
- Minimizing and restoring windows.
- Maximizing and unmaximizing windows.
- Closing windows.
- Providing workspace selection.
- Showing the current workspace indicator.

Keep components small and give each component a clearly defined responsibility.

## 6. Important Implementation Constraints

### 6.1. Window ordering

The authoritative array must represent the current actual taskbar order.

Do not create a second array that represents a different visual ordering.

All operations must update the same ordering model.

When the focused pill expands leftward, the focused window must move forward in the array and displaced windows must move behind it.

The resulting ordering must persist after the pill retracts.

The implementation must preserve the relative order of displaced items.

### 6.2. Window enumeration and lifecycle

The extension must handle both:
- Windows already open when the extension is enabled.
- Windows opened after the extension is enabled.

It must also handle window destruction and extension disablement without leaving stale references or duplicate items.

Investigate the appropriate combination of Mutter window signals and `Shell.WindowTracker` notifications for GNOME Shell 51.

Do not assume a single signal covers every lifecycle event.

Use stable window identity where appropriate and guard against duplicate additions.

### 6.3. Focus handling

The focused window must be obtained from GNOME/Mutter's actual focus state.

Do not implement an independent focus-selection algorithm.

After minimizing or closing a focused window, wait for GNOME to determine the next focused window and update the taskbar accordingly.

### 6.4. Window filtering

Do not blindly include every Mutter window.

Investigate:
- `is_skip_taskbar()`.
- Window types.
- Override-redirect windows.
- Transient dialogs.
- Internal Shell windows.
- Windows that should be excluded from the taskbar.

Document the final eligibility policy.

### 6.5. Panel placement

The taskbar must appear in the left panel section immediately after the workspace indicator.

Investigate the available GNOME Shell 51 panel integration APIs.

Avoid depending on private properties such as `_leftBox` unless necessary and justified.

If private APIs are unavoidable:
- Isolate their use in one module.
- Document why they are required.
- Add defensive checks.
- Keep the implementation compatible with the target GNOME version.

### 6.6. Animations and cleanup

Every animation must be cancelable.

Do not leave active transitions, timers, signal handlers, or references after an item is destroyed.

When focus changes during an existing animation, the component must transition to the new target state without producing duplicate actors or inconsistent geometry.

The extension's `disable()` method must completely clean up all resources it owns.

### 6.7. Marquee and edge fading

Do not assume that CSS masking or browser-style animation features are available in GNOME Shell's St environment.

Investigate suitable St, Clutter, Pango, and rendering facilities.

Use clipping for the title viewport.

Implement edge fading with a technique supported by the actual GNOME Shell rendering environment.

If a technique is not supported or performs poorly, investigate an alternative before compromising the visual requirement.

## 7. Development Workflow

Follow this workflow for every implementation phase:

1. Read the relevant requirements.
2. Inspect the relevant GNOME 51 APIs.
3. Implement the smallest coherent unit.
4. Run static checks and available tests.
5. Test in the isolated GNOME environment.
6. Inspect logs and runtime errors.
7. Update documentation.
8. Report completed work and remaining limitations.

Do not implement all features in a single large code change.

Do not mark a checkbox complete until the behavior has been implemented and tested to a reasonable degree.

If a feature cannot be tested in the current environment, mark it as implemented but unverified rather than claiming it works.

## 8. Implementation Roadmap

### Phase 0 — Repository and environment preparation

- [x] Inspect the repository and existing files.
- [x] Read `SPECIFICATION.md` completely.
- [x] Confirm the target GNOME Shell version is 51.
- [x] Identify the available GJS and Mutter versions.
- [x] Identify an isolated testing environment.
- [x] Document the test environment and its limitations.
- [x] Create the initial project structure.
- [x] Create a minimal README with development instructions.

**Deliverable:** A clean project repository and a documented, isolated development environment.

### Phase 1 — Minimal extension skeleton

- [x] Create `metadata.json` with GNOME Shell 51 compatibility.
- [x] Create the ES Module extension entry point.
- [x] Implement the extension lifecycle.
- [x] Implement safe initialization and teardown.
- [x] Add a minimal panel element in the required left-side position.
- [x] Verify that enabling and disabling the extension works.
- [x] Verify that disabling it leaves no residual actors or signal handlers.

**Deliverable:** A minimal GNOME Shell 51 extension that can be enabled and disabled safely.

### Phase 2 — Window discovery and tracking

- [x] Investigate the GNOME Shell 51 window enumeration APIs.
- [x] Implement discovery of existing eligible windows.
- [x] Implement tracking of newly created windows.
- [x] Implement tracking of destroyed windows.
- [x] Implement application association and icon retrieval.
- [x] Implement title tracking.
- [x] Implement focused-window tracking.
- [x] Implement workspace tracking.
- [x] Implement taskbar eligibility filtering.
- [x] Prevent duplicate window entries.
- [x] Verify that windows on all workspaces are discovered.

**Deliverable:** A reliable model of all eligible windows, independent of visual presentation.

### Phase 3 — Authoritative window ordering

- [x] Implement the authoritative ordered window array.
- [x] Append new windows to the end.
- [x] Remove destroyed windows.
- [x] Preserve ordering when focus changes.
- [x] Move overflow-activated windows to the front.
- [x] Implement the ordering operation required by leftward pill expansion.
- [x] Preserve the relative order of displaced windows.
- [x] Implement the drag-and-drop reordering operation (`moveToIndex`).
- [x] Ensure all consumers use the same ordering model.
- [x] Add tests for insertion, deletion, movement, and reordering.

**Deliverable:** A tested ordering model with no separate visual ordering.

### Phase 4 — Basic taskbar rendering

- [x] Implement the taskbar container.
- [x] Implement individual window buttons.
- [x] Display one icon per eligible window.
- [x] Match panel icon dimensions.
- [x] Display all windows independently of workspace.
- [x] Implement the focused and inactive visual states.
- [x] Implement basic hover feedback.
- [x] Verify that the taskbar does not change panel height.

**Deliverable:** A functional taskbar showing all eligible windows as individual icons.

### Phase 5 — Focus pill and title

- [x] Implement the focus pill.
- [x] Display the focused window's icon and title.
- [x] Define initial fixed pill dimensions.
- [x] Implement the title viewport.
- [x] Implement continuous horizontal marquee scrolling.
- [x] Add a blank gap between repeated title segments.
- [x] Implement edge fading.
- [x] Stop marquee scrolling when the window loses focus.
- [x] Implement the title tooltip below the panel.
- [x] Verify behavior with short, long, and changing window titles.

**Deliverable:** A focused window representation with the specified title and marquee behavior.

### Phase 6 — Mouse interaction and context menu

- [x] Implement left-click minimization of the focused window.
- [x] Implement restoration and activation of inactive windows.
- [x] Preserve maximized and unmaximized states.
- [x] Implement right-click detection on main taskbar items.
- [x] Implement the window context menu.
- [x] Implement minimize and restore actions.
- [x] Implement maximize and unmaximize actions.
- [x] Implement close.
- [x] Implement the workspace submenu.
- [x] Display the current workspace indicator.
- [x] Implement workspace movement behavior.
- [x] Wire pointer drag-and-drop reordering to the authoritative order.
- [x] Verify focus behavior after minimizing and closing windows.

**Deliverable:** Complete main taskbar interaction and context menu behavior.

### Phase 7 — Overflow menu

- [x] Implement dynamic calculation of available panel width.
- [x] Account for the overflow button's own width.
- [x] Determine which items fit in the main taskbar.
- [x] Implement the overflow button.
- [x] Implement the overflow popup.
- [x] Display an icon and title for every overflow window.
- [x] Implement continuous title marquee scrolling in overflow entries.
- [x] Implement individual close buttons.
- [x] Implement left-click activation.
- [x] Implement right-click activation.
- [x] Move activated overflow windows to the front of the authoritative array.
- [x] Animate the removal of closed overflow entries.
- [x] Ensure the menu always reflects the current array ordering.

**Deliverable:** A fully functional overflow mechanism.

### Phase 8 — Dynamic layout and persistent pill reordering

- [x] Implement rightward pill expansion when sufficient space exists.
- [x] Implement leftward pill expansion when rightward expansion is not possible.
- [x] Calculate the number of preceding items that must be displaced.
- [x] Implement persistent reordering in the authoritative array.
- [x] Preserve the relative order of displaced items.
- [x] Move items that no longer fit into overflow.
- [x] Recalculate the layout after focus changes.
- [x] Recalculate the layout after window creation and destruction.
- [x] Recalculate the layout after manual reordering.
- [x] Recalculate the layout after monitor or panel geometry changes.
- [x] Test focus changes near the beginning, middle, and end of the sequence.
- [x] Test repeated focus changes when overflow is already present.

**Deliverable:** A dynamic layout in which the pill, taskbar array, and overflow remain consistent.

### Phase 9 — Coordinated animations

- [x] Implement icon growth on window creation.
- [x] Implement icon shrinking on window closure.
- [x] Implement pill expansion.
- [x] Implement pill retraction.
- [x] Implement coordinated icon displacement.
- [x] Implement the correct animation sequence when a focused window opens.
- [x] Implement the correct animation sequence when a focused window closes.
- [x] Animate main taskbar and overflow transitions.
- [x] Animate drag-and-drop reordering.
- [x] Handle focus changes during ongoing animations.
- [x] Ensure destroyed actors are not referenced by active animations.
- [x] Test repeated and rapid focus changes.

**Deliverable:** Smooth and consistent taskbar transitions.

### Phase 10 — Robustness and compatibility

- [x] Test with multiple windows from the same application.
- [x] Test with windows from different applications.
- [x] Test windows on multiple workspaces.
- [x] Test minimized windows.
- [x] Test maximized and unmaximized windows.
- [x] Test long and dynamically changing titles.
- [x] Test windows opening and closing rapidly.
- [x] Test changes in available panel width.
- [ ] Test monitor configuration changes. (Implemented via `monitors-changed`; unverified because the headless harness cannot change the monitor configuration.)
- [x] Test repeated enable and disable cycles.
- [x] Check for memory leaks and stale signal connections.
- [x] Check logs for JavaScript errors and warnings.
- [x] Verify behavior after extension reload.
- [x] Verify that the host GNOME session has not been modified.

**Deliverable:** A stable extension suitable for regular use in GNOME Shell 51.

### Phase 11 — Final documentation and release preparation

- [x] Document the architecture.
- [x] Document the window filtering policy.
- [x] Document the ordering and leftward expansion algorithm.
- [x] Document the panel integration approach.
- [x] Document the isolated testing procedure.
- [x] Document known limitations.
- [x] Verify extension metadata.
- [x] Verify that no development-only files are included in the release.
- [x] Prepare a clean initial release.

**Deliverable:** A documented and reproducible GNOME Shell 51 extension.

### Review hardening pass

Independent review findings were verified against GNOME Shell 51.2 / Mutter
51.2 sources before changing anything.

- [x] Keep unresponsive but managed windows in the taskbar (`is-alive` is a
  ping result, not managedness) and keep their menu actions available.
- [x] Reject context-menu actions once the window is unmanaged.
- [x] Resolve focused transient dialogs to their eligible taskbar ancestor,
  including nested chains and a parent leaving/returning to the taskbar.
- [x] Read the panel icon size from the active theme via
  `St.ThemeNode.lookup_length('icon-size')` with a logged fallback.
- [x] Confirm that GNOME Shell disables ordinary extensions on the lock screen
  and persist user ordering in the extension's GSettings schema.
- [x] Replace animation counter arithmetic with per-animation identity tokens.
- [x] Run actor cleanup from the Clutter `destroy` signal so C-side destruction
  stops marquee timelines and tooltip chrome.
- [x] Replace the create-per-hover tooltip and its deferred destroy with one
  persistent Dash-style tooltip actor.
- [x] Drive marquee scrolling from a frame-clock `Clutter.Timeline` instead of a
  GLib timeout.
- [x] Keep idle-based layout scheduling (it already completes before redraw),
  and test coalescing plus teardown cancellation.
- [x] Derive the panel left box from the taskbar's ancestry and recover
  overflow after a failed width lookup.
- [x] Use GNOME Shell's own window-menu msgids (`Hide`, `Restore`,
  `Maximize`, `Close`) and Mutter's `Workspace %d`.
- [x] Make taskbar items and the overflow button keyboard focusable with Menu /
  Shift+F10 context menus.
- [x] Make drag targeting RTL-aware; document headless RTL limitations.
- [x] Re-verify all phase tests, smoke test, localization in `en`/`pt_BR`,
  syntax checks, JSDoc generation, packaging, and teardown logs.

## 9. Testing Requirements

Testing must cover both individual components and interactions between components.

Particularly important scenarios include:

### 9.1. Ordering tests

Initial sequence:

`A → B → C → D`

Expected operations:

| Operation | Expected sequence |
|---|---|
| Open E | A → B → C → D → E |
| Close B | A → C → D → E |
| Activate E from overflow | E → A → C → D |
| Focus change only | No ordering change |
| Leftward expansion of C | Apply the specified persistent displacement operation |

### 9.2. Overflow tests

- A single window fits.
- Several windows fit exactly.
- One additional window causes overflow.
- The focused window is near the end of the array.
- The focused window needs leftward expansion.
- The focused window is activated from overflow.
- A window is closed from overflow.
- Available panel width changes while overflow is open.

### 9.3. Focus and animation tests

- A new focused window opens.
- An inactive window receives focus.
- A focused window is minimized.
- A focused window is closed.
- Focus changes during pill expansion.
- Focus changes during pill retraction.
- A window title changes during marquee scrolling.

### 9.4. Workspace tests

- A window on another workspace is activated.
- An inactive window is moved to another workspace.
- The focused window is moved to another workspace.
- The number of workspaces changes.
- The active workspace changes independently of window focus.

## 10. Agent Reporting Requirements

At the end of each implementation phase, report:

1. What was implemented.
2. Which files were created or modified.
3. Which GNOME 51 APIs were used.
4. Which tests were executed.
5. Which tests passed or failed.
6. Whether testing occurred in an isolated environment.
7. Any remaining limitations or unresolved questions.
8. The next recommended implementation phase.

Do not claim that a feature works unless it has been tested or clearly label it as unverified.

Do not skip phases without explaining why.

Do not make broad architectural changes without explaining their impact on the functional specification.

## 11. Definition of Done

The project is complete when:

- All functional requirements in `SPECIFICATION.md` have been implemented.
- The implementation roadmap has been completed or remaining deviations have been explicitly documented.
- The extension runs on GNOME Shell 51.
- All major interactions have been tested in an isolated environment.
- Window ordering remains consistent with the specification.
- Overflow and pill expansion work together correctly.
- Animations do not leave inconsistent UI state.
- Extension disablement cleans up all resources.
- The host's primary GNOME session has never been used as a test environment.

**End of agent instructions and implementation plan.**