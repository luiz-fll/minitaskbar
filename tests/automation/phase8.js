import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';
import {ExtensionState} from 'resource:///org/gnome/shell/misc/extensionUtils.js';

const UUID = 'minitaskbar@luiz-fll.github.io';
const ROLE = 'gnome-minitaskbar';
const TIMEOUT_MS = 7000;
const POLL_MS = 50;

const WINDOW_COUNT = 12;
const BASE_TITLE = 'Phase8 Window With A Fairly Long Title';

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
        throw new Error(`Phase 8 assertion failed: ${message}`);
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
        `Phase 8 assertion failed: timed out waiting for ${description}${detail}`);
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

function findWindowByTitle(title) {
    return global.display.list_all_windows()
        .find(window => window.get_title() === title) ?? null;
}

async function waitForWindowByTitle(title) {
    return waitFor(() => findWindowByTitle(title),
        `Meta.Window titled "${title}"`);
}

async function focusWindow(window, description) {
    const start = Date.now();
    while (Date.now() - start < TIMEOUT_MS) {
        if (global.display.focus_window?.get_id() === window.get_id()) {
            // Require focus to stay put for a while; headless focus can
            // bounce briefly while windows are mapped or unmapped.
            let stable = true;
            for (let attempt = 0; attempt < 3; attempt++) {
                await Scripting.sleep(100);
                if (global.display.focus_window?.get_id() !== window.get_id()) {
                    stable = false;
                    break;
                }
            }
            if (stable) {
                await Scripting.waitLeisure();
                return;
            }
        }

        Main.activateWindow(window);
        await Scripting.sleep(100);
    }
    throw new Error(`Phase 8 assertion failed: could not focus ${description}`);
}

function assertConsistent(taskbar, order, label) {
    const entries = order.entries;
    const ids = entries.map(entry => entry.id);
    const overflow = taskbar.overflowEntries;
    const visible = taskbar.buttons.filter(button => button.visible);

    assert(ids.length === new Set(ids).size,
        `${label}: authoritative order has duplicate ids`);
    assert(taskbar.buttons.length === entries.length,
        `${label}: one button per ordered entry`);
    assert(visible.length + overflow.length === entries.length,
        `${label}: every entry is visible or in overflow`);
    assert(overflow.map(entry => entry.id).join(',') ===
        entries.slice(visible.length).map(entry => entry.id).join(','),
    `${label}: overflow must be the authoritative suffix`);
    for (let index = 0; index < visible.length; index++) {
        assert(visible[index].entry.id === entries[index].id,
            `${label}: visible items must be the authoritative prefix`);
    }

    const focused = entries.find(entry => entry.focused);
    if (focused) {
        assert(taskbar.getButtonById(focused.id)?.visible,
            `${label}: focused window must remain visible`);
    }
}

async function runScenario() {
    assert(Main.panel, 'GNOME Shell top panel is unavailable');
    await Scripting.waitLeisure();
    await waitForState(ExtensionState.ACTIVE, 'initial enable');

    await disableExtension();

    spawnClient('--title', BASE_TITLE, '--count', String(WINDOW_COUNT));
    for (let index = 1; index <= WINDOW_COUNT; index++)
        await waitForWindowByTitle(`${BASE_TITLE} ${index}`);
    await Scripting.sleep(300);

    await enableExtension();
    let {tracker, order, taskbar} = getObjects();

    await waitFor(() => taskbar.overflowButton !== null,
        'overflow button appears');
    await waitFor(() => taskbar.overflowEntries.length > 0,
        'some windows overflow');
    assertConsistent(taskbar, order, 'initial overflow');

    // ---------------------------------------------------------------------
    // Dragging only rearranges visible items: overflow is frozen
    // ---------------------------------------------------------------------
    const dragButton = taskbar.buttons.find(button => button.visible);
    assert(dragButton, 'test requires a visible button to drag');
    const overflowIdsBeforeDrag = taskbar.overflowEntries
        .map(entry => entry.id).join(',');
    const visibleCountBeforeDrag = taskbar.buttons
        .filter(button => button.visible).length;

    dragButton.emit('drag-begin');
    await Scripting.waitLeisure();
    assert(dragButton.cursor_type === Clutter.CursorType.GRABBING,
        'drag begin must show a grabbing cursor');
    assert(!dragButton.tooltipEnabled,
        'drag begin must suspend hover tooltips');

    const lastOther = taskbar.buttons
        .filter(button => button.visible && button !== dragButton)
        .at(-1);
    assert(lastOther, 'test requires another visible button');
    const [lastX] = lastOther.get_transformed_position();
    const [lastWidth] = lastOther.get_transformed_size();

    dragButton.emit('drag-update', lastX + lastWidth);
    await Scripting.sleep(100);
    await Scripting.waitLeisure();

    assert(taskbar.overflowEntries.map(entry => entry.id).join(',') ===
        overflowIdsBeforeDrag,
    'dragging must not move windows between the taskbar and overflow');
    assert(taskbar.buttons.filter(button => button.visible).length ===
        visibleCountBeforeDrag,
    'dragging must not change the visible item count');
    assert(Math.abs(dragButton.translation_x) > 0,
        'dragged item must follow the pointer');

    dragButton.emit('drag-end');
    await Scripting.waitLeisure();
    assert(dragButton.cursor_type !== Clutter.CursorType.GRABBING,
        'drag end must restore the cursor');
    assert(dragButton.tooltipEnabled,
        'drag end must re-enable hover tooltips');
    assertConsistent(taskbar, order, 'after drag');

    // ---------------------------------------------------------------------
    // Windows return to the taskbar when space becomes available
    // ---------------------------------------------------------------------
    const returningId = taskbar.overflowEntries[0].id;
    const visibleVictim = taskbar.buttons.find(
        button => button.visible && !button.entry.focused);
    assert(visibleVictim,
        'test requires a visible non-focused window to close');

    visibleVictim.entry.window.delete(global.get_current_time());
    await waitFor(() => tracker.getEntryById(visibleVictim.entryId) === null,
        'visible window removed from tracker');
    await waitFor(() => taskbar.getButtonById(returningId)?.visible,
        'overflow entry returns to the taskbar when visible width is freed');
    assertConsistent(taskbar, order, 'after overflow return');

    // ---------------------------------------------------------------------
    // Leftward expansion: focus an overflowed window, displace predecessors
    // ---------------------------------------------------------------------
    const target = await waitFor(() => taskbar.overflowEntries[0],
        'an overflowed window is available as expansion target');
    const targetId = target.id;
    const orderBefore = order.entries.map(entry => entry.id);
    const targetIndexBefore = order.indexOf(targetId);
    assert(targetIndexBefore >= 0, 'overflow target must be in the order');

    let expansionEvents = 0;
    const expansionSignalId = order.connect('left-expansion-applied', () => {
        expansionEvents++;
    });

    await focusWindow(target.window, 'overflow target');
    await waitFor(() => taskbar.getButtonById(targetId)?.visible,
        'focused overflow window becomes visible');
    await waitFor(() => order.indexOf(targetId) < targetIndexBefore,
        'focused window moves forward in the authoritative order');
    order.disconnect(expansionSignalId);

    assert(expansionEvents > 0,
        'leftward expansion must be driven by the order operation');

    const orderAfter = order.entries.map(entry => entry.id);
    const targetIndexAfter = orderAfter.indexOf(targetId);
    const displacedCount = targetIndexBefore - targetIndexAfter;
    const expectedOrder = [
        ...orderBefore.slice(0, targetIndexBefore - displacedCount),
        targetId,
        ...orderBefore.slice(targetIndexBefore + 1),
        ...orderBefore.slice(
            targetIndexBefore - displacedCount, targetIndexBefore),
    ];
    assert(orderAfter.join(',') === expectedOrder.join(','),
        'displaced windows must keep their relative order behind the rest');
    assertConsistent(taskbar, order, 'after leftward expansion');

    // ---------------------------------------------------------------------
    // Rightward expansion: front pill fits without any reordering
    // ---------------------------------------------------------------------
    const firstId = order.entries[0].id;
    const orderBeforeRight = order.entries.map(entry => entry.id);
    let moveEvents = 0;
    const moveSignalId = order.connect('window-moved', () => {
        moveEvents++;
    });

    await focusWindow(order.entries[0].window, 'front window');
    await Scripting.sleep(300);
    await Scripting.waitLeisure();
    order.disconnect(moveSignalId);

    assert(moveEvents === 0,
        'front pill must expand rightward without reordering');
    assert(order.entries.map(entry => entry.id).join(',') ===
        orderBeforeRight.join(','),
    'rightward expansion must preserve the order');
    assert(order.entries[0].id === firstId,
        'front window must remain first');
    assertConsistent(taskbar, order, 'after rightward expansion');

    // ---------------------------------------------------------------------
    // A window opened while overflowed comes first once focused
    // ---------------------------------------------------------------------
    const newcomerProc = spawnClient('--title', 'Phase8 Newcomer');
    const newcomer = await waitForWindowByTitle('Phase8 Newcomer');
    const newcomerEntry = await waitFor(() => tracker.getEntry(newcomer),
        'newcomer tracked');

    await waitFor(() => order.entries[0].id === newcomerEntry.id,
        'new focused window comes first while overflowed');
    await waitFor(() => taskbar.getButtonById(newcomerEntry.id)?.visible,
        'newcomer visible in the main taskbar');
    assertConsistent(taskbar, order, 'after newcomer');

    // ---------------------------------------------------------------------
    // Repeated focus changes with overflow already present
    // ---------------------------------------------------------------------
    for (let iteration = 0; iteration < 3; iteration++) {
        const item = taskbar.overflowEntries[0];
        assert(item, `overflow entry available at iteration ${iteration}`);

        await focusWindow(item.window, `overflow entry ${iteration}`);
        await waitFor(() => taskbar.getButtonById(item.id)?.visible,
            `focused overflow entry ${iteration} becomes visible`);
        assertConsistent(taskbar, order,
            `repeated focus change ${iteration}`);
    }

    // ---------------------------------------------------------------------
    // Overflow menu stays ordered through an animated removal
    // ---------------------------------------------------------------------
    const overflowMenu = taskbar.overflowMenu;
    assert(overflowMenu, 'overflow menu must exist with the overflow button');
    overflowMenu.open();
    await Scripting.waitLeisure();
    const menuIds = () => overflowMenu.items
        .map(item => item.entry.id).join(',');
    const overflowIds = () => taskbar.overflowEntries
        .map(entry => entry.id).join(',');
    assert(menuIds() === overflowIds(),
        'overflow menu must mirror the overflow suffix in order');

    const overflowVictim = taskbar.overflowEntries[0];
    overflowVictim.window.delete(global.get_current_time());
    await waitFor(() =>
        !taskbar.overflowEntries.some(entry => entry.id === overflowVictim.id),
    'victim removed from the overflow suffix');
    await waitFor(() => menuIds() === overflowIds(),
        'overflow menu order must survive the removal animation');
    overflowMenu.close();
    await Scripting.waitLeisure();

    // ---------------------------------------------------------------------
    // Manual reordering recalculates the layout
    // ---------------------------------------------------------------------
    const lastId = order.entries[order.entries.length - 1].id;
    assert(order.moveToIndex(lastId, 0),
        'manual reorder to front must succeed');
    await waitFor(() =>
        taskbar.get_child_at_index(0)?.entryId === lastId,
    'actor order follows manual reordering');
    await waitFor(() => taskbar.getButtonById(lastId)?.visible,
        'manually reordered window becomes visible');
    assertConsistent(taskbar, order, 'after manual reorder');

    stopClient(newcomerProc);
    await waitFor(() => tracker.getEntryById(newcomerEntry.id) === null,
        'newcomer removed');

    await disableExtension();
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
