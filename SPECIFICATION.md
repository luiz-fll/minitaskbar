# GNOME Window Taskbar — Functional Specification

**Target platform:** GNOME Shell 51  
**Project type:** GNOME Shell Extension  
**Implementation language:** JavaScript (GJS, ES Modules)  
**Interface location:** GNOME top panel, left section

## 1. Project Overview

The goal of this project is to create a compact window taskbar integrated into the GNOME top panel, inspired by the Windows 7 taskbar.

Unlike application launchers or grouped taskbars, this extension represents individual windows. Every eligible open window has its own icon, even when multiple windows belong to the same application.

The focused window is visually distinguished by an expandable pill containing its application icon and window title. Other windows are represented by icons only.

The taskbar must dynamically manage the available panel space, rearrange its items when necessary, and provide an overflow menu for windows that cannot fit in the main panel area.

The overall experience should feel native to GNOME while preserving the interaction model and compact visual identity of a traditional taskbar.

## 2. Panel Integration and Position

The taskbar must occupy the left section of the GNOME top panel, immediately after the workspace indicator.

Requirements:

- Integrate with the existing GNOME panel.
- Preserve the panel's height.
- Align icons with other panel indicators.
- Use icon dimensions equivalent to those of other panel icons.
- Avoid overlapping or interfering with existing panel elements.
- Respect the available horizontal space.

The extension must use the most appropriate GNOME Shell 51 API for panel integration. Private panel internals should be avoided unless there is no suitable public alternative.

## 3. Window Representation

Every eligible open window must have an individual taskbar item.

Windows must be displayed regardless of their workspace.

The taskbar has two visual states:

### 3.1. Inactive window

An inactive window is represented by:

- Its application icon.
- Standard panel icon dimensions.
- No permanently visible title.

### 3.2. Focused window

The focused window is represented by:

- Its application icon.
- Its title, displayed beside the icon.
- An expandable pill surrounding both elements.

The pill must visually distinguish the focused window. Its appearance should be inspired by the hover highlight used by other GNOME panel components.

The focused state must reflect the actual window focus managed by GNOME, not an independently maintained approximation.

## 4. Focus Pill

The focused window's icon and title must be enclosed by a pill-shaped highlight.

The pill has a fixed target width and height. Its dimensions must not grow according to the length of the window title.

The pill must expand and retract smoothly when focus changes.

Its default expansion direction is to the right of the window icon. When there is insufficient space on the right, the pill must expand to the left.

The pill's color, exact dimensions, and typography remain configurable design decisions for a later visual refinement stage.

As an initial sizing guideline, the pill's total width should be approximately 3–4 standard icon widths.

## 5. Window Title and Marquee Animation

The focused window title must appear inside the pill.

The title area has a fixed width. Long titles must scroll horizontally instead of being truncated permanently.

Requirements:

- Short titles remain stationary.
- Scrolling starts automatically when the title exceeds the available width.
- The scrolling animation is continuous.
- There must be no initial or final pause.
- A blank gap must separate the end of the title from the beginning of its repeated text.
- Both horizontal edges of the title viewport must have a fading effect.
- Text must remain clipped within the title viewport.
- Scrolling must stop when the window loses focus.

The same continuous marquee behavior must be used for window titles in the overflow menu.

## 6. Hover Behavior and Window Tooltip

Hovering over a taskbar item must display the usual GNOME panel hover highlight.

In addition, a tooltip-like title box must appear immediately below the panel, similar to the behavior found in desktop docks.

The title box must:

- Have a white background.
- Use black text.
- Display the complete window title.
- Appear below the corresponding taskbar item.
- Disappear when the pointer leaves the item.

This behavior applies to both focused and inactive windows.

The tooltip must not interfere with the normal operation of the panel or the taskbar's context menus.

## 7. Mouse Interaction

### 7.1. Left-click on a main taskbar item

If the clicked window is already focused:

- Minimize the window.

If the clicked window is not focused:

- Restore it if it is minimized.
- Activate it.
- Preserve its current maximized or unmaximized state.

The extension must not maximize a window merely because the user clicks its taskbar item.

### 7.2. Right-click on a main taskbar item

Right-clicking a main taskbar item must open its context menu below the panel.

### 7.3. Overflow menu interaction

Inside the overflow menu:

- Left-clicking a window activates it.
- Right-clicking a window also activates it.
- Clicking the X button closes the corresponding window.

The right-click behavior inside the overflow menu is intentionally different from the right-click behavior on the main taskbar.

## 8. Window Context Menu

The context menu must appear below the panel and provide the following actions:

- Restore or minimize, depending on the current state.
- Maximize or unmaximize, depending on the current state.
- Close.
- Move to workspace.

The menu labels must reflect the current state of the selected window.

### 8.1. Workspace selection

The workspace submenu must list all existing workspaces.

Each workspace entry must have:

- Its workspace identifier or name.
- A circular indicator showing the workspace currently containing the selected window.

Selecting another workspace moves the selected window to that workspace.

The user's current workspace must remain unchanged if the selected window is not focused.

If the selected window is currently focused, moving it to another workspace must also move the user to that destination workspace.

Selecting a workspace must not otherwise change the window's focus or activate an inactive window.

## 9. Window Ordering

The taskbar must maintain an ordered array of open windows.

This array represents the actual current ordering of taskbar items. It is the authoritative ordering model used by both the main taskbar and the overflow menu.

There must not be a separate logical ordering and visual ordering.

### 9.1. Ordering rules

- A newly opened window is appended to the end of the array.
- A closed window is removed from the array.
- Remaining elements shift to fill the vacated position.
- The user can reorder windows by dragging their icons.
- Activating a window from the overflow menu moves that window to the first position in the array.
- Activating a window already visible in the main taskbar does not change its position.
- Expanding the focus pill to the left may reorder the array.
- Reordering caused by pill expansion is permanent and remains after the pill retracts.

### 9.2. Reordering caused by leftward pill expansion

When the pill cannot expand to the right and must expand to the left, it must take the necessary space from preceding taskbar items.

The focused window is moved forward in the array, and the displaced items are moved behind the remaining items.

For example:

Initial order:

`A → B → C → D`

Window C receives focus and needs to expand to the left:

`A → C → D → B`

In this example, C moves ahead of B, and B is displaced to the end of the sequence.

If additional space is needed, the operation must displace as many preceding items as necessary, preserving the relative order of the displaced items.

This is a real ordering operation, not merely a temporary visual transformation.

The resulting sequence must remain unchanged after the pill retracts.

## 10. Overflow Menu

When the available panel width is insufficient to display all taskbar items, an overflow button must appear.

The overflow button opens a menu containing the windows that do not fit in the main taskbar area.

Each overflow entry must contain:

- Application icon.
- Window title.
- Continuous horizontal title marquee when necessary.
- An X button to close the window.

### 10.1. Overflow ordering

The overflow menu must display windows in the same order as the authoritative taskbar array.

It must not maintain an independent ordering.

### 10.2. Activating an overflow window

When a window is activated from the overflow menu:

1. Restore it if minimized.
2. Activate it.
3. Move it to the first position in the taskbar array.
4. Recalculate the main taskbar and overflow distribution.
5. Animate the resulting layout changes.

### 10.3. Closing an overflow window

When a window is closed from the overflow menu:

1. Remove it from the taskbar array.
2. Remove its menu entry.
3. Animate the remaining entries upward to fill the empty space.
4. Recalculate the main taskbar and overflow distribution.

### 10.4. Overflow button visibility

The overflow button must appear only when at least one window cannot fit in the main taskbar area.

Its own width must be included when calculating the available space.

## 11. Dynamic Layout and Pill Expansion

The taskbar must continuously calculate how many items can fit in the available panel width.

The calculation must consider:

- Available horizontal panel space.
- Standard icon dimensions.
- Spacing between items.
- Fixed pill dimensions.
- Overflow button dimensions.
- The current focused window.

The focused window must receive priority when distributing items between the main taskbar and overflow.

### 11.1. Rightward expansion

The pill must first attempt to expand to the right of its icon.

If sufficient space is available, neighboring items must be shifted smoothly to accommodate it.

### 11.2. Leftward expansion

If sufficient space is not available to the right, the pill must expand to the left.

The focused item must move forward in the actual taskbar array, displacing preceding items toward the end of the sequence.

Displaced items that no longer fit must appear in the overflow menu.

### 11.3. Layout recalculation

The layout must be recalculated whenever:

- A window opens.
- A window closes.
- Focus changes.
- The window order changes.
- The panel's available width changes.
- The monitor configuration changes.
- The pill expands or retracts.
- A window is moved to another workspace.

The overflow menu is always a representation of the items that do not fit in the main area, based on the current array order and layout constraints.

## 12. Animations

All layout changes must be animated smoothly.

### 12.1. Pill expansion and retraction

When a window receives focus:

1. The pill expands around its icon.
2. Its title becomes visible.
3. Neighboring icons move to accommodate the new dimensions.

When a window loses focus:

1. Its title disappears.
2. The pill retracts.
3. Neighboring icons move to their new positions.

The default expansion and retraction direction is rightward, except when space constraints require leftward expansion.

### 12.2. Opening a new window

When a new window opens:

1. Its icon appears with a growth animation.
2. If it is the focused window, the pill expands after the icon has appeared.

### 12.3. Closing an inactive window

When an inactive window closes:

1. Its icon shrinks until it disappears.
2. Remaining icons move to fill the empty space.

### 12.4. Closing the focused window

When the focused window closes:

1. Its pill retracts.
2. Its icon shrinks until it disappears.
3. GNOME determines the next focused window.
4. The taskbar updates according to the focus notification received from GNOME.

### 12.5. Reordering animations

All item movements caused by layout changes must be animated.

This includes:

- Pill expansion and retraction.
- Overflow entry and removal.
- Window activation from overflow.
- Drag-and-drop reordering.
- Window creation and closing.
- Leftward pill expansion and the resulting array reordering.

Animations must not leave stale positions, duplicate items, or inconsistent taskbar state.

## 13. Window Management and Filtering

The extension must track all eligible windows across all workspaces.

It must observe:

- Window creation.
- Window destruction.
- Focus changes.
- Window minimization and restoration.
- Maximization and unmaximization.
- Workspace changes.
- Window title changes.
- Application association changes, when relevant.

The extension must use GNOME Shell and Mutter window-management facilities.

Windows that are not intended to appear in a taskbar must be filtered out. This includes internal Shell windows and windows marked to be excluded from the taskbar.

The implementation must carefully distinguish ordinary windows from transient dialogs, utility windows, popups, and other special window types. The final filtering policy must be documented and tested.

The extension must not create its own window activation or focus policy. GNOME remains responsible for selecting the next focused window after minimization or closure.

## 14. Visual Parameters to Be Finalized

The following values remain open for visual refinement:

- Pill background color.
- Focus highlight appearance.
- Title font size.
- Pill width and height.
- Icon spacing.
- Animation durations.
- Animation easing curves.
- Edge-fade intensity.
- Marquee repetition gap.
- Overflow menu dimensions.
- Tooltip dimensions and positioning.

The initial sizing reference is a standard panel icon as the base unit.

The pill width should initially be tested at approximately 3–4 icon widths.

These values must be validated with different display scales, panel configurations, and GNOME themes.

## 15. Design Principles

1. The taskbar represents individual windows, not applications.
2. All eligible windows are represented, regardless of workspace.
3. The focused window always receives a visual highlight.
4. The logical ordering and visual ordering are identical.
5. The overflow menu is an extension of the same ordered window sequence.
6. Leftward pill expansion may permanently change the window ordering.
7. GNOME remains responsible for focus selection.
8. Animations must remain synchronized with actual layout and ordering changes.
9. The extension must integrate with the GNOME panel without changing its height.
10. All implementation decisions must be compatible with GNOME Shell 51.

## 16. Acceptance Criteria

The extension is considered functionally complete when:

- [ ] Each eligible open window has an individual taskbar item.
- [ ] Windows from different workspaces are all represented.
- [ ] The focused window displays its icon, title, and pill.
- [ ] Long titles scroll continuously with a repetition gap and edge fading.
- [ ] Hover displays the GNOME-style highlight and title tooltip.
- [ ] Left-click minimizes the focused window and activates other windows.
- [ ] Right-click opens the window context menu.
- [ ] Workspace selection follows the specified movement behavior.
- [ ] The taskbar maintains and updates its ordered window array.
- [ ] Drag-and-drop changes the actual ordering.
- [ ] Activating a window from overflow moves it to the front.
- [ ] Leftward pill expansion performs persistent array reordering.
- [ ] Overflow correctly reflects the current array and available width.
- [ ] Opening and closing windows produce the specified animations.
- [ ] Disabling the extension cleans up all actors, signals, timers, and animations.
- [ ] The extension works on GNOME Shell 51 without destabilizing the Shell.

**End of specification.**