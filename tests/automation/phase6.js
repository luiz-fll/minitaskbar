import Gio from 'gi://Gio';

import {domain} from 'gettext';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';
import {ExtensionState} from 'resource:///org/gnome/shell/misc/extensionUtils.js';

const UUID = 'minitaskbar@luiz-fll.github.io';
const ShellTranslations = domain('gnome-shell');
const ROLE = 'gnome-minitaskbar';
const TIMEOUT_MS = 7000;
const POLL_MS = 50;

const SUPPORT_SCRIPT = Gio.File.new_for_uri(import.meta.url)
    .get_parent()
    .get_parent()
    .get_child('support')
    .get_child('test-window.js')
    .get_path();

const clients = [];

export const METRICS = {};

function assert(condition, message) {
    if (!condition)
        throw new Error(`Phase 6 assertion failed: ${message}`);
}

function spawnClient(...args) {
    assert(Gio.File.new_for_path(SUPPORT_SCRIPT).query_exists(null),
        `test client script is missing: ${SUPPORT_SCRIPT}`);

    const launcher = new Gio.SubprocessLauncher({
        flags: Gio.SubprocessFlags.NONE,
    });
    launcher.setenv('GTK_A11Y', 'none', true);
    launcher.setenv('NO_AT_BRIDGE', '1', true);
    launcher.setenv('GDK_BACKEND', 'wayland', true);

    const proc = launcher.spawnv(['gjs', '-m', SUPPORT_SCRIPT, ...args]);
    clients.push(proc);
    return proc;
}

function stopClient(proc) {
    const index = clients.indexOf(proc);
    if (index >= 0)
        clients.splice(index, 1);

    try {
        proc.force_exit();
    } catch (error) {
        // The child may already have exited.
    }

    try {
        proc.wait(null);
    } catch (error) {
        // The child may already have been reaped.
    }
}

function stopAllClients() {
    for (const proc of [...clients])
        stopClient(proc);
}

async function waitFor(predicate, description, timeoutMs = TIMEOUT_MS) {
    const start = Date.now();
    let lastError = null;

    while (Date.now() - start < timeoutMs) {
        try {
            const result = predicate();
            if (result) {
                await Scripting.waitLeisure();
                return result;
            }
        } catch (error) {
            lastError = error;
        }
        await Scripting.sleep(POLL_MS);
    }

    const detail = lastError ? `: ${lastError.message}` : '';
    throw new Error(
        `Phase 6 assertion failed: timed out waiting for ${description}${detail}`);
}

function getExtension() {
    const extension = Main.extensionManager.lookup(UUID);
    assert(extension, `extension ${UUID} is not loaded`);
    return extension;
}

async function waitForState(expectedState, description) {
    await waitFor(() => getExtension().state === expectedState,
        `${description} (extension state ${expectedState})`);
    await Scripting.waitLeisure();
}

async function disableExtension() {
    const extension = getExtension();
    assert(extension.enabled,
        'extension should be enabled before disabling it');

    const current = global.settings.get_strv('enabled-extensions');
    global.settings.set_strv(
        'enabled-extensions', current.filter(uuid => uuid !== UUID));

    await waitForState(ExtensionState.INACTIVE, 'disable extension');
}

async function enableExtension() {
    const current = global.settings.get_strv('enabled-extensions');
    if (!current.includes(UUID))
        global.settings.set_strv('enabled-extensions', [...current, UUID]);

    await waitForState(ExtensionState.ACTIVE, 'enable extension');
}

function getObjects() {
    const extension = getExtension();
    const tracker = extension.stateObj?.windowTracker ?? null;
    const order = extension.stateObj?.windowOrder ?? null;
    const indicator = Main.panel.statusArea[ROLE] ?? null;
    const taskbar = indicator?.taskbar ?? null;

    assert(tracker, 'extension does not expose an active window tracker');
    assert(order, 'extension does not expose an active window order');
    assert(indicator, 'taskbar indicator is not in the panel');
    assert(taskbar, 'indicator does not expose the taskbar');
    return {tracker, order, indicator, taskbar};
}

function assertTaskbarOrder(taskbar, order, label) {
    const entries = order.entries;
    assert(taskbar.get_n_children() === entries.length,
        `${label}: taskbar child count must match order length`);

    for (let index = 0; index < entries.length; index++) {
        const button = taskbar.get_child_at_index(index);
        assert(button.entryId === entries[index].id,
            `${label}: actor at ${index} does not match order entry`);
        assert(taskbar.getButtonById(entries[index].id) === button,
            `${label}: button lookup by id failed at ${index}`);
    }

    const ids = taskbar.buttons.map(button => button.entryId);
    assert(new Set(ids).size === ids.length,
        `${label}: taskbar contains duplicate buttons`);
}

function findWindowByTitle(title) {
    return global.display.list_all_windows()
        .find(window => window.get_title() === title) ?? null;
}

async function waitForWindowByTitle(title) {
    return waitFor(() => findWindowByTitle(title),
        `Meta.Window titled "${title}"`);
}

function focusId() {
    return global.display.focus_window?.get_id() ?? null;
}

async function runScenario() {
    assert(Main.panel, 'GNOME Shell top panel is unavailable');
    await Scripting.waitLeisure();
    await waitForState(ExtensionState.ACTIVE, 'initial enable');

    await disableExtension();

    spawnClient('--title', 'Phase6 Alpha');
    const alphaWindow = await waitForWindowByTitle('Phase6 Alpha');
    spawnClient('--title', 'Phase6 Beta');
    const betaWindow = await waitForWindowByTitle('Phase6 Beta');
    spawnClient('--title', 'Phase6 Gamma');
    const gammaWindow = await waitForWindowByTitle('Phase6 Gamma');
    await Scripting.sleep(200);

    await enableExtension();
    let {tracker, order, taskbar} = getObjects();

    const alphaEntry = tracker.getEntry(alphaWindow);
    const betaEntry = tracker.getEntry(betaWindow);
    const gammaEntry = tracker.getEntry(gammaWindow);
    assert(alphaEntry && betaEntry && gammaEntry,
        'all windows must have tracker entries');

    await waitFor(() => taskbar.getButtonById(alphaEntry.id) &&
        taskbar.getButtonById(betaEntry.id) &&
        taskbar.getButtonById(gammaEntry.id),
    'taskbar buttons created');

    const alphaButton = taskbar.getButtonById(alphaEntry.id);
    const betaButton = taskbar.getButtonById(betaEntry.id);
    const gammaButton = taskbar.getButtonById(gammaEntry.id);

    // ---------------------------------------------------------------------
    // Left click: focused minimizes, inactive restores and activates
    // ---------------------------------------------------------------------
    alphaWindow.activate(global.get_current_time());
    await waitFor(() => alphaEntry.focused, 'Alpha focused');

    alphaButton.emit('clicked', 1);
    await waitFor(() => alphaWindow.minimized && alphaEntry.minimized,
        'focused window minimized by click');

    alphaButton.emit('clicked', 1);
    await waitFor(() => !alphaWindow.minimized && alphaEntry.focused,
        'minimized window restored and activated by click');

    // Maximized state must survive minimize/restore through clicks.
    alphaWindow.maximize();
    await waitFor(() => alphaEntry.maximized, 'Alpha maximized');
    alphaWindow.activate(global.get_current_time());
    await waitFor(() => alphaEntry.focused, 'Alpha focused before click');
    alphaButton.emit('clicked', 1);
    await waitFor(() => alphaEntry.minimized, 'maximized window minimized');
    alphaButton.emit('clicked', 1);
    await waitFor(() => !alphaEntry.minimized && alphaEntry.focused,
        'maximized window restored');
    assert(alphaWindow.is_maximized(),
        'clicking must preserve the maximized state');
    alphaWindow.unmaximize();
    await waitFor(() => !alphaEntry.maximized, 'Alpha unmaximized');

    // Clicking an inactive window activates it without maximizing it.
    assert(!betaWindow.is_maximized(),
        'Beta should start unmaximized');
    betaButton.emit('clicked', 1);
    await waitFor(() => betaEntry.focused &&
        focusId() === betaEntry.id,
    'inactive window activated by click');
    assert(!betaWindow.minimized,
        'activating an unminimized window must not minimize it');
    assert(!betaWindow.is_maximized(),
        'clicking must not maximize an unmaximized window');

    // ---------------------------------------------------------------------
    // Context menu: state-dependent labels and actions
    // ---------------------------------------------------------------------
    betaButton.emit('context-menu-requested');
    await Scripting.waitLeisure();
    let contextMenu = taskbar.contextMenu;
    assert(contextMenu, 'right-click signal must open a context menu');
    assert(contextMenu.menu.isOpen, 'context menu must be open');
    assert(contextMenu.sourceButton === betaButton,
        'context menu must be anchored to the clicked button');
    assert(contextMenu.minimizeItem.label.text ===
        ShellTranslations.gettext('Hide'),
    'unminimized window menu must offer Mutter\'s minimize label');
    assert(contextMenu.maximizeItem.label.text ===
        ShellTranslations.gettext('Maximize'),
    'unmaximized window menu must offer Mutter\'s maximize label');
    assert(contextMenu.closeItem.label.text ===
        ShellTranslations.gettext('Close'),
    'context menu must offer Mutter\'s close label');
    assert(contextMenu.workspaceItems.length ===
        global.workspace_manager.get_n_workspaces(),
    'context menu must list every workspace directly');
    assert(contextMenu.workspaceItems.every(item =>
        item.get_parent() === contextMenu.menu.box),
    'workspace entries must be direct menu children, not a submenu');

    // Open popups suppress hover tooltips (Dash behavior), and opening one
    // cancels an already armed hover delay.
    assert(taskbar.buttons.every(button => !button.tooltipEnabled),
        'open context menu must suppress taskbar tooltips');
    const hoverProbe = taskbar.buttons.find(button => button !== betaButton);
    hoverProbe._scheduleTooltip();
    assert(hoverProbe._tooltipTimeoutId > 0,
        'hover delay must be armed for the suppression test');
    betaButton.emit('context-menu-requested');
    await Scripting.waitLeisure();
    contextMenu = taskbar.contextMenu;
    assert(hoverProbe._tooltipTimeoutId === 0,
        'opening a menu must cancel a pending hover delay');

    contextMenu.minimizeItem.activate(null);
    await waitFor(() => betaWindow.minimized && betaEntry.minimized,
        'context menu minimizes the window');
    await waitFor(() => taskbar.buttons.every(button => button.tooltipEnabled),
        'closing the context menu must re-enable tooltips');

    betaButton.emit('context-menu-requested');
    await Scripting.waitLeisure();
    contextMenu = taskbar.contextMenu;
    assert(contextMenu.minimizeItem.label.text ===
        ShellTranslations.gettext('Restore'),
    'minimized window menu must offer Mutter\'s restore label');
    contextMenu.minimizeItem.activate(null);
    await waitFor(() => !betaWindow.minimized && betaEntry.focused,
        'context menu restores and activates the window');

    betaButton.emit('context-menu-requested');
    await Scripting.waitLeisure();
    contextMenu = taskbar.contextMenu;
    contextMenu.maximizeItem.activate(null);
    await waitFor(() => betaWindow.is_maximized() && betaEntry.maximized,
        'context menu maximizes the window');

    betaButton.emit('context-menu-requested');
    await Scripting.waitLeisure();
    contextMenu = taskbar.contextMenu;
    assert(contextMenu.maximizeItem.label.text ===
        ShellTranslations.gettext('Restore'),
    'maximized window menu must offer Mutter\'s restore label');
    contextMenu.maximizeItem.activate(null);
    await waitFor(() => !betaWindow.is_maximized() && !betaEntry.maximized,
        'context menu unmaximizes the window');

    // Unsupported window capabilities must disable the matching actions.
    const capabilityItems = [
        ['can_minimize', 'minimizeItem'],
        ['can_maximize', 'maximizeItem'],
        ['can_close', 'closeItem'],
    ];
    const originalCapabilities = new Map();
    for (const [method] of capabilityItems)
        originalCapabilities.set(method, betaWindow[method]);

    try {
        for (const [method] of capabilityItems)
            betaWindow[method] = () => false;

        betaButton.emit('context-menu-requested');
        await Scripting.waitLeisure();
        contextMenu = taskbar.contextMenu;
        for (const [method, item] of capabilityItems) {
            assert(!contextMenu[item].sensitive,
                `${method}() false must disable the corresponding action`);
        }
    } finally {
        for (const [method] of capabilityItems)
            betaWindow[method] = originalCapabilities.get(method);
    }

    // ---------------------------------------------------------------------
    // Workspace submenu: indicator and movement semantics
    // ---------------------------------------------------------------------
    alphaWindow.activate(global.get_current_time());
    await waitFor(() => alphaEntry.focused, 'Alpha focused before move test');

    const betaWorkspace = betaWindow.get_workspace();
    betaButton.emit('context-menu-requested');
    await Scripting.waitLeisure();
    contextMenu = taskbar.contextMenu;

    let workspaceItems = contextMenu.workspaceItems;
    assert(workspaceItems.length ===
        global.workspace_manager.get_n_workspaces(),
    'workspace list must list every workspace');
    assert(workspaceItems.every(item => item.label.text.length > 0),
        'every workspace item must have a label');
    const currentItems = workspaceItems.filter(item => item.current);
    assert(currentItems.length === 1 &&
        currentItems[0].workspace === betaWorkspace,
    'exactly the window workspace must carry the dot indicator');

    const activeBeforeMove =
        global.workspace_manager.get_active_workspace();
    const otherWorkspace = workspaceItems
        .find(item => !item.current).workspace;
    assert(otherWorkspace && otherWorkspace !== betaWorkspace,
        'test requires a second workspace');

    workspaceItems.find(item => item.workspace === otherWorkspace)
        .activate(null);
    await waitFor(() => betaWindow.get_workspace() === otherWorkspace,
        'inactive window moved to the selected workspace');
    assert(global.workspace_manager.get_active_workspace() ===
        activeBeforeMove,
    'moving an inactive window must not change the active workspace');
    assert(focusId() === alphaEntry.id,
        'moving an inactive window must not change focus');

    // Moving the focused window must follow it to the destination.
    await waitFor(() => !taskbar.contextMenu?.menu?.isOpen,
        'context menu closed before focusing Beta');
    await Scripting.sleep(300);
    Main.activateWindow(betaWindow);
    await waitFor(() => betaEntry.focused, 'Beta focused before move');
    const betaCurrentWorkspace = betaWindow.get_workspace();
    const activeBeforeFocusedMove =
        global.workspace_manager.get_active_workspace();
    assert(betaCurrentWorkspace === activeBeforeFocusedMove,
        'activating a window must activate its workspace');

    betaButton.emit('context-menu-requested');
    await Scripting.waitLeisure();
    contextMenu = taskbar.contextMenu;
    const destination = contextMenu.workspaceItems
        .find(item => item.workspace !== betaCurrentWorkspace).workspace;
    assert(destination, 'test requires a destination workspace');
    contextMenu.workspaceItems
        .find(item => item.workspace === destination).activate(null);

    await waitFor(() => betaWindow.get_workspace() === destination,
        'focused window moved to destination');
    await waitFor(() =>
        global.workspace_manager.get_active_workspace() === destination,
    'active workspace follows the focused moved window');
    assert(focusId() === betaEntry.id,
        'moving a focused window must keep it focused');

    // ---------------------------------------------------------------------
    // Drag-and-drop reordering through the pointer-drag signal path
    // ---------------------------------------------------------------------
    const dragButton = taskbar.buttons[0];
    const dragId = dragButton.entryId;
    const lastButton = taskbar.buttons[taskbar.buttons.length - 1];
    const [lastX] = lastButton.get_transformed_position();
    const [lastWidth] = lastButton.get_transformed_size();
    const farRightX = lastX + lastWidth - 1;

    dragButton.emit('drag-begin');
    await Scripting.waitLeisure();
    assert(taskbar.draggingId === dragId,
        'drag begin must mark the dragged window');
    assert(dragButton.has_style_class_name('gnome-minitaskbar-dragging'),
        'drag begin must add the dragging style');

    dragButton.emit('drag-update', farRightX);
    await Scripting.waitLeisure();
    assert(order.entries[order.length - 1].id === dragId,
        'drag update must commit the new position to WindowOrder');
    assertTaskbarOrder(taskbar, order, 'drag to the end');

    const firstOtherButton = taskbar.buttons.find(
        button => button.entryId !== dragId);
    const [firstX] = firstOtherButton.get_transformed_position();
    dragButton.emit('drag-update', firstX - 10);
    await Scripting.waitLeisure();
    assert(order.entries[0].id === dragId,
        'dragging back to the start must reorder again');
    assertTaskbarOrder(taskbar, order, 'drag back to the start');

    dragButton.emit('drag-end');
    await Scripting.waitLeisure();
    assert(taskbar.draggingId === null,
        'drag end must clear the drag state');
    assert(!dragButton.has_style_class_name('gnome-minitaskbar-dragging'),
        'drag end must remove the dragging style');

    // Cancellation restores the sequence that existed before the drag.
    const orderBeforeCancel = order.entries.map(entry => entry.id);
    const cancelButton = taskbar.buttons[1];
    cancelButton.emit('drag-begin');
    cancelButton.emit('drag-update', farRightX);
    await Scripting.waitLeisure();
    assert(order.entries[order.length - 1].id === cancelButton.entryId,
        'drag before cancellation must move the item');
    cancelButton.emit('drag-cancel');
    await Scripting.waitLeisure();
    assert(order.entries.map(entry => entry.id).join(',') ===
        orderBeforeCancel.join(','),
    'drag cancellation must restore the original sequence');
    assert(taskbar.draggingId === null,
        'drag cancellation must clear the drag state');
    assertTaskbarOrder(taskbar, order, 'after drag cancellation');

    // ---------------------------------------------------------------------
    // Close action: application responsiveness must not block it
    // ---------------------------------------------------------------------
    // is_alive only tracks ping responses; an unresponsive application is
    // still closable and must remain actionable in the menu.
    Object.defineProperty(gammaWindow, 'is_alive',
        {configurable: true, value: false});
    gammaButton.emit('context-menu-requested');
    await Scripting.waitLeisure();
    contextMenu = taskbar.contextMenu;
    assert(contextMenu._isWindowUsable(),
        'unresponsive but managed window must stay usable');
    contextMenu.closeItem.activate(null);
    await waitFor(() => findWindowByTitle('Phase6 Gamma') === null,
        'window closed from the context menu');
    await waitFor(() => taskbar.getButtonById(gammaEntry.id) === null,
        'closed window button removed');

    // The menu is a snapshot: once the window is unmanaged, its captured
    // actions must become no-ops instead of touching a disposed window.
    assert(!contextMenu._isWindowUsable(),
        'menu must reject a window that has been unmanaged');
    contextMenu._closeWindow();
    contextMenu._maximizeOrUnmaximize();
    contextMenu._minimizeOrRestore();

    // ---------------------------------------------------------------------
    // Teardown during an active drag
    // ---------------------------------------------------------------------
    const dragTeardownButton = taskbar.buttons[0];
    dragTeardownButton.emit('drag-begin');
    await Scripting.waitLeisure();
    assert(taskbar.draggingId === dragTeardownButton.entryId,
        'drag must be active before teardown');
    const taskbarDuringDrag = taskbar;

    await disableExtension();
    assert(taskbarDuringDrag.draggingId === null,
        'disable must clear the active drag state');
    assert(!(ROLE in Main.panel.statusArea),
        'indicator must be removed from the panel');

    // ---------------------------------------------------------------------
    // Teardown with an open context menu
    // ---------------------------------------------------------------------
    await enableExtension();
    ({tracker, order, taskbar} = getObjects());
    await waitFor(() => taskbar.get_n_children() === 2,
        're-enable after drag teardown');
    assertTaskbarOrder(taskbar, order, 'after drag teardown re-enable');

    const betaButtonNow = taskbar.getButtonById(
        tracker.getEntry(betaWindow).id);
    assert(betaButtonNow, 'Beta button must exist after re-enable');

    betaButtonNow.emit('context-menu-requested');
    await Scripting.waitLeisure();
    const menuToDestroy = taskbar.contextMenu;
    assert(menuToDestroy, 'context menu must exist before disable');
    let menuActorDestroyed = false;
    menuToDestroy.menu.actor.connect('destroy', () => {
        menuActorDestroyed = true;
    });

    await disableExtension();
    assert(menuActorDestroyed,
        'context menu actor must be destroyed on disable');
    assert(!(ROLE in Main.panel.statusArea),
        'indicator must be removed from the panel');

    await Scripting.sleep(200);
}

export async function run() {
    try {
        await runScenario();
    } finally {
        stopAllClients();
        await Scripting.sleep(150);
        await Scripting.waitLeisure();
    }
}

export function finish() {
    stopAllClients();
}
