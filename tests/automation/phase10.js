import Gio from 'gi://Gio';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';
import {ExtensionState} from 'resource:///org/gnome/shell/misc/extensionUtils.js';

const UUID = 'minitaskbar@luiz-fll.github.io';
const ROLE = 'gnome-minitaskbar';
const TIMEOUT_MS = 10000;
const POLL_MS = 50;
const RELOAD_CYCLES = 5;

const LONG_TITLE =
    'Phase10 Long Window Title With Enough Text To Continuously Scroll Inside The Pill';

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
        throw new Error(`Phase 10 assertion failed: ${message}`);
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
        `Phase 10 assertion failed: timed out waiting for ${description}${detail}`);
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

function getLeftBox() {
    return Main.panel?.statusArea?.activities?.container?.get_parent() ??
        null;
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

function getMenuCount() {
    return (Main.panel.menuManager._menus ?? []).length;
}

function assertConsistent(taskbar, order, label) {
    const entries = order.entries;
    const ids = entries.map(entry => entry.id);
    assert(ids.length === new Set(ids).size,
        `${label}: duplicate entries`);
    assert(taskbar.buttons.length === entries.length,
        `${label}: button count mismatch`);

    const overflow = taskbar.overflowEntries;
    const visible = taskbar.buttons.filter(button => button.visible);
    assert(visible.length + overflow.length === entries.length,
        `${label}: items lost between taskbar and overflow`);
    assert(overflow.map(entry => entry.id).join(',') ===
        entries.slice(visible.length).map(entry => entry.id).join(','),
    `${label}: overflow must be the authoritative suffix`);
}

async function runScenario() {
    assert(Main.panel, 'GNOME Shell top panel is unavailable');
    await Scripting.waitLeisure();
    await waitForState(ExtensionState.ACTIVE, 'initial enable');

    await disableExtension();

    const baseline = {
        leftBoxChildren: getLeftBox().get_n_children(),
        menus: getMenuCount(),
    };

    // ---------------------------------------------------------------------
    // Same application, different applications, long title
    // ---------------------------------------------------------------------
    spawnClient('--title', 'P10 Same', '--count', '3');
    const sameWindows = [];
    for (let index = 1; index <= 3; index++)
        sameWindows.push(await waitForWindowByTitle(`P10 Same ${index}`));

    spawnClient('--title', 'P10 Other B',
        '--app-id', 'org.gnome.MiniTaskbarTestClientB');
    const otherB = await waitForWindowByTitle('P10 Other B');

    spawnClient('--title', 'P10 Other C',
        '--app-id', 'org.gnome.MiniTaskbarTestClientC');
    const otherC = await waitForWindowByTitle('P10 Other C');

    const longProc = spawnClient('--title', 'P10 Long',
        '--alt-title', LONG_TITLE,
        '--app-id', 'org.gnome.MiniTaskbarTestClientD');
    const longWindow = await waitForWindowByTitle('P10 Long');

    await Scripting.sleep(300);
    await enableExtension();
    let {tracker, order, taskbar} = getObjects();

    await waitFor(() => taskbar.buttons.length === 6,
        'six windows tracked');
    assertConsistent(taskbar, order, 'initial robustness set');

    const sameEntries = sameWindows.map(window => tracker.getEntry(window));
    assert(sameEntries.every(entry => entry !== null),
        'same-application windows must all be tracked');
    const sameAppId = sameEntries[0].appId;
    assert(sameAppId !== null &&
        sameEntries.every(entry => entry.appId === sameAppId),
    'windows from one application must share the app id');
    assert(sameEntries.every(entry => entry.icon !== null),
        'same-application windows must have icons');

    const otherBEntry = tracker.getEntry(otherB);
    const otherCEntry = tracker.getEntry(otherC);
    assert(otherBEntry && otherCEntry,
        'different-application windows must be tracked');
    assert(otherBEntry.appId !== otherCEntry.appId,
        'different applications must have different app ids');

    // ---------------------------------------------------------------------
    // Multiple workspaces, sticky, minimized, maximized
    // ---------------------------------------------------------------------
    const secondWorkspace = tracker.workspaces[1];
    assert(secondWorkspace, 'test requires a second workspace');

    sameWindows[0].change_workspace(secondWorkspace);
    await waitFor(() =>
        tracker.getEntry(sameWindows[0])?.workspaceIndex ===
            secondWorkspace.index(),
    'window moved to another workspace');
    assert(taskbar.getButtonById(tracker.getEntry(sameWindows[0]).id),
        'off-workspace window must keep its taskbar item');

    sameWindows[1].stick();
    await waitFor(() => tracker.getEntry(sameWindows[1])?.onAllWorkspaces,
        'window made sticky');
    assert(tracker.windowCount === 6,
        'all windows must remain tracked across workspaces');
    sameWindows[1].unstick();
    await waitFor(() => !tracker.getEntry(sameWindows[1])?.onAllWorkspaces,
        'window unstuck');

    sameWindows[0].change_workspace(tracker.activeWorkspace);
    await waitFor(() =>
        tracker.getEntry(sameWindows[0])?.workspace ===
            tracker.activeWorkspace,
    'window moved back to the active workspace');

    const minimizeWindow = sameWindows[2];
    minimizeWindow.minimize();
    await waitFor(() => tracker.getEntry(minimizeWindow)?.minimized,
        'minimized window tracked');
    minimizeWindow.unminimize();
    await waitFor(() => !tracker.getEntry(minimizeWindow)?.minimized,
        'window restored from minimize');

    const maximizeWindow = otherB;
    maximizeWindow.maximize();
    await waitFor(() => tracker.getEntry(maximizeWindow)?.maximized,
        'maximized window tracked');
    maximizeWindow.unmaximize();
    await waitFor(() => !tracker.getEntry(maximizeWindow)?.maximized,
        'window restored from maximize');

    // ---------------------------------------------------------------------
    // Long and dynamically changing title
    // ---------------------------------------------------------------------
    const longEntry = tracker.getEntry(longWindow);
    const longButton = taskbar.getButtonById(longEntry.id);
    assert(longButton, 'long-title window must have a button');
    longProc.send_signal(10);
    await waitFor(() => longEntry.title === LONG_TITLE,
        'long title applied');
    await waitFor(() => longButton.accessible_name === LONG_TITLE &&
        longButton.marquee.text === LONG_TITLE,
    'button and marquee follow the dynamic title');

    // ---------------------------------------------------------------------
    // Rapid window opening and closing
    // ---------------------------------------------------------------------
    const rapidProcs = [];
    for (let index = 0; index < 4; index++)
        rapidProcs.push(spawnClient('--title', `P10 Rapid ${index}`));
    await Scripting.sleep(100);
    for (const proc of rapidProcs)
        stopClient(proc);
    await Scripting.sleep(700);
    await Scripting.waitLeisure();
    assert(!taskbar.buttons.some(button =>
        button.entry.title.startsWith('P10 Rapid')),
    'rapidly closed windows must leave no taskbar items');
    assertConsistent(taskbar, order, 'after rapid lifecycle');

    // ---------------------------------------------------------------------
    // Available panel width changes
    // ---------------------------------------------------------------------
    const leftBox = getLeftBox();
    const dummy = new St.Widget({width: 300, height: 1, reactive: false});
    leftBox.add_child(dummy);
    Main.panel.queue_relayout();
    await waitFor(() => taskbar.overflowButton !== null,
        'overflow appears when panel width shrinks');
    const overflowWithDummy = taskbar.overflowEntries.length;
    assert(overflowWithDummy > 0,
        'shrinking available width must overflow items');

    dummy.destroy();
    Main.panel.queue_relayout();
    await waitFor(() => taskbar.overflowEntries.length < overflowWithDummy ||
        taskbar.overflowButton === null,
    'overflow shrinks when panel width returns');
    assertConsistent(taskbar, order, 'after width change');

    // ---------------------------------------------------------------------
    // Repeated enable/disable cycles (extension reload)
    // ---------------------------------------------------------------------
    let expectedWindows = tracker.windowCount;
    for (let cycle = 0; cycle < RELOAD_CYCLES; cycle++) {
        const current = getObjects();
        const currentTaskbar = current.taskbar;
        const buttons = currentTaskbar.buttons;
        const destroyed = buttons.map(() => false);
        buttons.forEach((button, index) => {
            button.connect('destroy', () => {
                destroyed[index] = true;
            });
        });

        await disableExtension();

        assert(!(ROLE in Main.panel.statusArea),
            `cycle ${cycle}: indicator removed`);
        assert(destroyed.every(Boolean),
            `cycle ${cycle}: every button destroyed`);
        assert(currentTaskbar.buttons.length === 0,
            `cycle ${cycle}: taskbar entries cleared`);
        assert(getMenuCount() === baseline.menus,
            `cycle ${cycle}: menu manager returned to baseline`);
        assert(getLeftBox().get_n_children() === baseline.leftBoxChildren,
            `cycle ${cycle}: panel left box returned to baseline`);
        assert(Main.uiGroup.get_children().every(child =>
            !child.name?.startsWith('gnome-minitaskbar-window-')),
        `cycle ${cycle}: no taskbar window actors left in uiGroup`);

        await enableExtension();
        ({tracker, order, taskbar} = getObjects());
        expectedWindows = tracker.windowCount;
        await waitFor(() => taskbar.buttons.length === expectedWindows,
            `cycle ${cycle}: windows rediscovered`);
        assertConsistent(taskbar, order, `cycle ${cycle}`);
    }

    // ---------------------------------------------------------------------
    // Final teardown and post-disable safety
    // ---------------------------------------------------------------------
    const finalTaskbar = taskbar;
    const finalTracker = tracker;
    await disableExtension();

    assert(!(ROLE in Main.panel.statusArea),
        'final disable removes the indicator');
    assert(!finalTracker.active && finalTracker.windowCount === 0,
        'final tracker is inactive and empty');
    assert(finalTaskbar.buttons.length === 0,
        'final taskbar has no entries');

    // Mutating windows after teardown must not reach the old objects.
    longWindow.activate(global.get_current_time());
    await Scripting.sleep(300);
    assert(finalTracker.windowCount === 0,
        'no signals may reach the destroyed tracker');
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
