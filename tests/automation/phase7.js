import Gio from 'gi://Gio';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';
import {ExtensionState} from 'resource:///org/gnome/shell/misc/extensionUtils.js';

const UUID = 'minitaskbar@luiz-fll.github.io';
const ROLE = 'gnome-minitaskbar';
const TIMEOUT_MS = 7000;
const POLL_MS = 50;

const WINDOW_COUNT = 12;
const BASE_TITLE = 'Phase7 Window With A Fairly Long Title';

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
        throw new Error(`Phase 7 assertion failed: ${message}`);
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
        `Phase 7 assertion failed: timed out waiting for ${description}${detail}`);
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

function assertOverflowConsistent(taskbar, order, label) {
    const entries = order.entries;
    const overflow = taskbar.overflowEntries;
    const visible = taskbar.buttons.filter(button => button.visible);

    assert(taskbar.buttons.length === entries.length,
        `${label}: one button per ordered entry`);
    assert(visible.length + overflow.length === entries.length,
        `${label}: every entry is either visible or in overflow`);

    const expectedOverflow = entries.slice(visible.length);
    assert(overflow.map(entry => entry.id).join(',') ===
        expectedOverflow.map(entry => entry.id).join(','),
    `${label}: overflow must be the authoritative suffix`);

    for (let index = 0; index < visible.length; index++) {
        assert(visible[index].entry.id === entries[index].id,
            `${label}: visible items must be the authoritative prefix`);
    }

    const ids = taskbar.buttons.map(button => button.entryId);
    assert(new Set(ids).size === ids.length,
        `${label}: taskbar contains duplicate buttons`);
}

async function runScenario() {
    assert(Main.panel, 'GNOME Shell top panel is unavailable');
    await Scripting.waitLeisure();
    await waitForState(ExtensionState.ACTIVE, 'initial enable');

    let {taskbar} = getObjects();
    assert(taskbar.overflowButton === null,
        'overflow button must be hidden with no windows');

    await disableExtension();

    const clientProc = spawnClient(
        '--title', BASE_TITLE,
        '--count', String(WINDOW_COUNT));
    const windows = [];
    for (let index = 1; index <= WINDOW_COUNT; index++)
        windows.push(await waitForWindowByTitle(`${BASE_TITLE} ${index}`));
    await Scripting.sleep(300);

    await enableExtension();
    let objects = getObjects();
    let {tracker, order} = objects;
    taskbar = objects.taskbar;

    await waitFor(() => taskbar.overflowButton !== null,
        'overflow button appears when items do not fit');
    await waitFor(() => taskbar.overflowEntries.length > 0,
        'at least one window overflows');

    assert(taskbar.availableWidth > 0,
        'available taskbar width must be measured');
    assert(taskbar.buttons.length === WINDOW_COUNT,
        'all eligible windows must have taskbar buttons');

    await waitFor(() => taskbar.overflowMenu &&
        taskbar.overflowMenu.items.length === taskbar.overflowEntries.length,
    'overflow menu mirrors hidden entries');
    assertOverflowConsistent(taskbar, order, 'initial distribution');

    // The rendered row, including the overflow button, must fit the width.
    const indicator = Main.panel.statusArea[ROLE];
    const [indicatorX] = indicator.container.get_transformed_position();
    const overflowButton = taskbar.overflowButton;
    const [overflowX] = overflowButton.get_transformed_position();
    const [overflowWidth] = overflowButton.get_transformed_size();
    assert(overflowX + overflowWidth - indicatorX <=
        taskbar.availableWidth + 1,
    'visible items plus overflow button must fit the available width');
    assert(taskbar.get_child_at_index(taskbar.get_n_children() - 1) ===
        overflowButton,
    'overflow button must be the last taskbar child');

    // ---------------------------------------------------------------------
    // Overflow menu contents, marquee, live ordering
    // ---------------------------------------------------------------------
    overflowButton.emit('clicked', 1);
    await waitFor(() => taskbar.overflowMenu?.isOpen,
        'overflow menu opens');
    const menu = taskbar.overflowMenu;
    assert(taskbar.buttons.every(button => !button.tooltipEnabled),
        'open overflow menu must suppress taskbar tooltips');

    await waitFor(() => menu.items.length === taskbar.overflowEntries.length,
        'menu item count matches overflow count');
    for (let index = 0; index < menu.items.length; index++) {
        const item = menu.items[index];
        assert(item.entry.id === taskbar.overflowEntries[index].id,
            'menu must follow the authoritative order');
        assert(item.marquee.text === item.entry.title,
            'menu item must show its window title');
        assert(item.closeButton !== null,
            'menu item must have a close button');
        assert(item.marquee.viewportWidth > 0,
            'menu item title must have a viewport');
    }
    await waitFor(() => menu.items.some(item => item.marquee.scrolling),
        'long overflow titles scroll');
    assert(menu.items.every(item =>
        !item.marquee.fadesVisible || item.marquee.fadeWidth > 0),
    'scrolling overflow titles use an alpha edge fade');

    const firstOverflowId = menu.items[0].entry.id;
    const secondOverflowId = menu.items[1].entry.id;
    const targetIndex = order.indexOf(firstOverflowId);
    assert(order.moveToIndex(secondOverflowId, targetIndex),
        'reordering overflow entries must succeed');
    await waitFor(() => menu.items[0]?.entry.id === secondOverflowId,
        'open overflow menu follows an order reorder');
    assertOverflowConsistent(taskbar, order, 'after overflow reorder');

    // ---------------------------------------------------------------------
    // Activation from overflow: focus, restore, move to front
    // ---------------------------------------------------------------------
    const activateItem = menu.items[0];
    const activateEntry = activateItem.entry;
    activateItem.activate(null);
    // Headless Mutter can transiently deny focus requests; retry activation
    // while still requiring the window to become focused.
    await waitFor(() => {
        if (global.display.focus_window?.get_id() !== activateEntry.id) {
            try {
                Main.activateWindow(activateEntry.window);
            } catch (error) {
                // The window may be gone; the assertion below will fail.
            }
        }
        return global.display.focus_window?.get_id() === activateEntry.id;
    }, 'overflow activation focuses the window');
    await waitFor(() => order.entries[0].id === activateEntry.id,
        'activated overflow window moves to the front');
    await waitFor(() => !menu.isOpen, 'menu closes after activation');
    await waitFor(() =>
        taskbar.getButtonById(activateEntry.id)?.visible,
    'activated window becomes visible in the main taskbar');
    await waitFor(() => taskbar.buttons.every(button => button.tooltipEnabled),
        'closing the overflow menu must re-enable tooltips');

    // ---------------------------------------------------------------------
    // Close button removes the window and animates the entry away
    // ---------------------------------------------------------------------
    overflowButton.emit('clicked', 1);
    await waitFor(() => menu.isOpen, 'overflow menu reopens for close test');
    await waitFor(() => menu.items.length > 0,
        'overflow menu has entries before closing');
    const victim = menu.items[menu.items.length - 1];
    const victimEntry = victim.entry;
    const overflowBeforeClose = menu.items.length;
    let victimDestroyed = false;
    victim.connect('destroy', () => {
        victimDestroyed = true;
    });

    victim.closeButton.emit('clicked', 1);
    await waitFor(() => tracker.getEntryById(victimEntry.id) === null,
        'window closed from the overflow menu');
    await waitFor(() => victimDestroyed,
        'closed overflow entry animates out and is destroyed');
    await waitFor(() => menu.items.length === overflowBeforeClose - 1,
        'remaining overflow entries are updated');

    // ---------------------------------------------------------------------
    // Teardown with an open overflow menu
    // ---------------------------------------------------------------------
    await waitFor(() => menu.items.length > 0,
        'overflow still has entries before teardown');
    const menuActor = menu.menu.actor;
    let menuDestroyed = false;
    menuActor.connect('destroy', () => {
        menuDestroyed = true;
    });

    await disableExtension();
    assert(menuDestroyed, 'overflow menu actor must be destroyed on disable');
    assert(!(ROLE in Main.panel.statusArea),
        'indicator must be removed from the panel');

    // ---------------------------------------------------------------------
    // Overflow disappears when items fit again
    // ---------------------------------------------------------------------
    await enableExtension();
    ({tracker, order, taskbar} = getObjects());
    await waitFor(() => taskbar.overflowButton !== null,
        'overflow returns after re-enable');

    let guard = 0;
    while (taskbar.overflowButton !== null && guard++ < WINDOW_COUNT + 2) {
        const countBefore = taskbar.buttons.length;
        const entry = order.entries[order.entries.length - 1];
        assert(entry, 'there must be a window left to close');

        entry.window.delete(global.get_current_time());
        await waitFor(() => tracker.getEntryById(entry.id) === null,
            'window removed while shrinking overflow');
        await waitFor(() => taskbar.buttons.length === countBefore - 1,
            'taskbar button removed while shrinking overflow');
        await Scripting.waitLeisure();
    }

    assert(taskbar.overflowButton === null,
        'overflow button must disappear when everything fits');
    assert(taskbar.buttons.every(button => button.visible),
        'all remaining items must be visible without overflow');
    assert(taskbar.overflowMenu.items.length === 0,
        'overflow menu must be empty when overflow disappears');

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
