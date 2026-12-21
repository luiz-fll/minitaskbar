import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';
import {ExtensionState} from 'resource:///org/gnome/shell/misc/extensionUtils.js';

const UUID = 'minitaskbar@luiz-fll.github.io';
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
        throw new Error(`Phase 4 assertion failed: ${message}`);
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
        `Phase 4 assertion failed: timed out waiting for ${description}${detail}`);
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

function assertRendered(taskbar, order, label) {
    const entries = order.entries;
    const buttons = taskbar.buttons;

    assert(taskbar.get_n_children() === entries.length,
        `${label}: taskbar child count ${taskbar.get_n_children()} does not match order length ${entries.length}`);
    assert(buttons.length === entries.length,
        `${label}: button list length does not match order length`);

    for (let index = 0; index < entries.length; index++) {
        const entry = entries[index];
        const button = buttons[index];

        assert(taskbar.get_child_at_index(index) === button,
            `${label}: actor at ${index} is not the button for id ${entry.id}`);
        assert(button.entry === entry,
            `${label}: button at ${index} references a different entry`);
        assert(button.entryId === entry.id,
            `${label}: button id mismatch at ${index}`);
        assert(taskbar.getButtonById(entry.id) === button,
            `${label}: id lookup does not return the button at ${index}`);
        assert(button.iconActor !== null &&
            button.contains(button.iconActor),
            `${label}: button ${entry.id} has no icon actor inside it`);
    }

    const ids = buttons.map(button => button.entryId);
    assert(new Set(ids).size === ids.length,
        `${label}: taskbar contains duplicate window buttons`);
}

async function runScenario() {
    assert(Main.panel, 'GNOME Shell top panel is unavailable');
    await Scripting.waitLeisure();
    await waitForState(ExtensionState.ACTIVE, 'initial enable');

    const baselinePanelHeight = Main.panel.height;
    assert(baselinePanelHeight > 0, 'panel height should be positive');

    let {taskbar} = getObjects();
    assert(taskbar.buttons.length === 0,
        'headless test should start with no taskbar items');

    await disableExtension();

    // Spawn windows in a known order so stable sequence and creation order
    // agree. Alpha supports a title change via SIGUSR1.
    const alphaProc = spawnClient(
        '--title', 'Phase4 Alpha',
        '--alt-title', 'Phase4 Alpha Renamed');
    const alphaWindow = await waitForWindowByTitle('Phase4 Alpha');
    const betaProc = spawnClient('--title', 'Phase4 Beta');
    const betaWindow = await waitForWindowByTitle('Phase4 Beta');
    const gammaProc = spawnClient('--title', 'Phase4 Gamma');
    const gammaWindow = await waitForWindowByTitle('Phase4 Gamma');
    // Let Wayland management settle so all three are pre-existing.
    await Scripting.sleep(200);

    await enableExtension();
    let objects = getObjects();
    let {tracker, order} = objects;
    taskbar = objects.taskbar;

    assert(objects.indicator.track_hover === false,
        'taskbar indicator itself must not track hover');
    assert(objects.indicator.get_theme_node().get_border_width(0) === 0,
        'taskbar indicator must not add its own pill border');

    await waitFor(() => taskbar.get_n_children() === 3,
        'three pre-existing windows rendered');
    assertRendered(taskbar, order, 'initial render');

    const alphaEntry = tracker.getEntry(alphaWindow);
    const betaEntry = tracker.getEntry(betaWindow);
    const gammaEntry = tracker.getEntry(gammaWindow);
    assert(alphaEntry && betaEntry && gammaEntry,
        'all pre-existing windows must have tracker entries');
    assert(taskbar.buttons[0].entry === alphaEntry &&
        taskbar.buttons[1].entry === betaEntry &&
        taskbar.buttons[2].entry === gammaEntry,
    'taskbar must render entries in authoritative stable-sequence order');
    assert(taskbar.buttons[0].entry.stableSequence <
        taskbar.buttons[1].entry.stableSequence &&
        taskbar.buttons[1].entry.stableSequence <
        taskbar.buttons[2].entry.stableSequence,
    'initial rendering must follow ascending stable sequence');

    // Adding buttons must not change the panel height.
    assert(Main.panel.height === baselinePanelHeight,
        'taskbar items must not change panel height');

    // Item structure: native panel look, hover support, valid icon.
    for (const button of taskbar.buttons) {
        assert(button.reactive && button.track_hover,
            `button ${button.entryId} must be reactive and track hover`);
        assert(button.has_style_class_name('panel-button'),
            `button ${button.entryId} must use the panel button theme style`);
        assert(button.has_style_class_name('gnome-minitaskbar-item'),
            `button ${button.entryId} must have the taskbar item style class`);
        assert(button.iconSize > 0 && button.iconSize < Main.panel.height,
            `button ${button.entryId} icon size must fit the panel`);
        assert(button.iconActor !== null,
            `button ${button.entryId} must have an icon actor`);
        assert(Math.round(
            button.get_theme_node().get_horizontal_padding()) === 24,
        `button ${button.entryId} must use standard panel horizontal padding`);
        assert(button.get_height() === Main.panel.height,
            `button ${button.entryId} hover pill must match panel height`);
    }

    // Keyboard accessibility: taskbar items are focusable panel buttons with
    // an accessible name, and the context menu is reachable without a mouse.
    for (const button of taskbar.buttons) {
        assert(button.can_focus,
            `button ${button.entryId} must participate in keyboard focus`);
        assert(button.accessible_name.length > 0,
            `button ${button.entryId} must expose an accessible name`);
    }

    const keyboardButton = taskbar.buttons[0];
    let keyboardRequests = 0;
    const keyboardSignal = keyboardButton.connect('context-menu-requested',
        () => keyboardRequests++);
    const keyEvent = (symbol, state = 0) => ({
        get_key_symbol: () => symbol,
        get_state: () => state,
    });

    assert(keyboardButton._onKeyPress(keyEvent(Clutter.KEY_Menu)) ===
        Clutter.EVENT_STOP,
    'the Menu key must be consumed');
    assert(keyboardRequests === 1,
        'the Menu key must request the context menu');
    assert(taskbar.contextMenu?.sourceButton === keyboardButton,
        'keyboard request must open the context menu for the button');
    taskbar._destroyContextMenu();

    assert(keyboardButton._onKeyPress(
        keyEvent(Clutter.KEY_F10, Clutter.ModifierType.SHIFT_MASK)) ===
        Clutter.EVENT_STOP,
    'Shift+F10 must be consumed');
    assert(keyboardRequests === 2,
        'Shift+F10 must request the context menu');
    taskbar._destroyContextMenu();

    assert(keyboardButton._onKeyPress(keyEvent(Clutter.KEY_F10)) ===
        Clutter.EVENT_PROPAGATE,
    'plain F10 must not open the context menu');
    assert(keyboardRequests === 2,
        'plain F10 must not request the context menu');
    keyboardButton.disconnect(keyboardSignal);

    // Icon size comes from the active panel theme, with a documented
    // fallback when no panel anchor is available.
    const extension = getExtension();
    const indicatorModule = await import(
        extension.dir.get_child('src')
            .get_child('taskbarIndicator.js').get_uri());
    const themedIconSize = indicatorModule.getPanelIconSize();
    assert(themedIconSize > 0 && themedIconSize < Main.panel.height,
        'panel icon size must come from the theme and fit the panel');
    assert(themedIconSize === taskbar.iconSize,
        'taskbar must use the panel icon size');
    assert(indicatorModule.getPanelIconSize(null) === 16,
        'missing panel anchor must use the documented 16px fallback');

    // Focus state follows GNOME focus.
    alphaWindow.activate(global.get_current_time());
    await waitFor(() => tracker.focusedEntry?.id === alphaEntry.id,
        'Alpha focused');
    await waitFor(() => {
        const alphaButton = taskbar.getButtonById(alphaEntry.id);
        return alphaButton.has_style_pseudo_class('checked') &&
            !taskbar.getButtonById(betaEntry.id)
                .has_style_pseudo_class('checked') &&
            !taskbar.getButtonById(gammaEntry.id)
                .has_style_pseudo_class('checked');
    }, 'Alpha button focused state');

    betaWindow.activate(global.get_current_time());
    await waitFor(() => tracker.focusedEntry?.id === betaEntry.id,
        'Beta focused');
    await waitFor(() => {
        const betaButton = taskbar.getButtonById(betaEntry.id);
        return betaButton.has_style_pseudo_class('checked') &&
            !taskbar.getButtonById(alphaEntry.id)
                .has_style_pseudo_class('checked');
    }, 'Beta button focused state');

    // A new window is appended, not inserted by any other criterion.
    const deltaProc = spawnClient('--title', 'Phase4 Delta');
    const deltaWindow = await waitForWindowByTitle('Phase4 Delta');
    const deltaEntry = await waitFor(() => tracker.getEntry(deltaWindow),
        'Delta tracked');
    await waitFor(() => taskbar.getButtonById(deltaEntry.id) !== null,
        'Delta rendered');
    assertRendered(taskbar, order, 'after Delta opened');
    assert(taskbar.buttons[taskbar.buttons.length - 1].entry === deltaEntry,
        'new window must append to the end of the taskbar');

    // A closed window is removed and remaining items shift.
    const betaButton = taskbar.getButtonById(betaEntry.id);
    let betaButtonDestroyed = false;
    betaButton.connect('destroy', () => {
        betaButtonDestroyed = true;
    });

    stopClient(betaProc);
    await waitFor(() => taskbar.getButtonById(betaEntry.id) === null &&
        taskbar.get_n_children() === 3,
    'Beta removed from taskbar');
    assert(betaButtonDestroyed,
        'removed window button must be destroyed');
    assertRendered(taskbar, order, 'after Beta closed');

    // Authoritative reordering is reflected in the actor order.
    assert(order.moveToIndex(deltaEntry.id, 0),
        'drag reorder must move Delta to the front');
    await Scripting.waitLeisure();
    assertRendered(taskbar, order, 'after drag reorder');

    assert(order.moveToFront(gammaEntry.id),
        'overflow activation must move Gamma to the front');
    await Scripting.waitLeisure();
    assertRendered(taskbar, order, 'after overflow activation');

    assert(order.displaceForLeftExpansion(alphaEntry.id, 1),
        'left expansion must reorder Alpha');
    await Scripting.waitLeisure();
    assertRendered(taskbar, order, 'after left expansion');
    assert(taskbar.buttons.map(button => button.entryId).join(',') ===
        order.entries.map(entry => entry.id).join(','),
    'taskbar actor order must equal authoritative order');

    // Windows on another workspace remain rendered.
    const otherWorkspace = tracker.workspaces.find(
        workspace => workspace.index() !==
            tracker.getEntry(alphaWindow).workspaceIndex);
    assert(otherWorkspace, 'headless test requires another workspace');
    alphaWindow.change_workspace(otherWorkspace);
    await waitFor(() =>
        tracker.getEntry(alphaWindow)?.workspaceIndex ===
            otherWorkspace.index(),
    'Alpha moved to another workspace');
    assert(taskbar.getButtonById(alphaEntry.id) !== null,
        'off-workspace window must keep its taskbar button');
    assertRendered(taskbar, order, 'after workspace change');

    // Title changes reach the button.
    alphaProc.send_signal(10);
    await waitFor(() => tracker.getEntry(alphaWindow)?.title ===
        'Phase4 Alpha Renamed', 'Alpha title update');
    await waitFor(() =>
        taskbar.getButtonById(alphaEntry.id)?.accessible_name ===
            'Phase4 Alpha Renamed',
    'button accessible name follows the title');

    // App/icon refresh recreates the icon actor instead of leaving it bound
    // to the previous Shell.App object.
    const alphaButton = taskbar.getButtonById(alphaEntry.id);
    const oldIconActor = alphaButton.iconActor;
    const originalGetWindowApp = tracker._getWindowApp;
    const simulatedIcon = Gio.ThemedIcon.new('phase4-simulated-icon');
    const simulatedApp = {
        get_id: () => alphaEntry.appId,
        get_name: () => alphaEntry.appName,
        get_icon: () => simulatedIcon,
    };

    tracker._getWindowApp = () => simulatedApp;
    tracker._onTrackedWindowsChanged();
    await waitFor(() => alphaEntry.app === simulatedApp &&
        alphaButton.iconActor !== oldIconActor,
    'app refresh recreates the icon actor');
    assert(alphaEntry.icon.equal(simulatedIcon),
        'entry must expose the refreshed icon');
    assert(alphaButton.iconActor.gicon.equal(simulatedIcon),
        'fallback icon actor must use the refreshed icon');

    tracker._getWindowApp = originalGetWindowApp;
    tracker._onTrackedWindowsChanged();
    await waitFor(() => alphaEntry.app !== simulatedApp,
        'real application association restored');

    // Teardown: every item and the container are destroyed on disable.
    const buttonsBeforeDisable = taskbar.buttons;
    const buttonDestroyed = new Map(
        buttonsBeforeDisable.map(button => [button.entryId, false]));
    for (const button of buttonsBeforeDisable) {
        button.connect('destroy', () => {
            buttonDestroyed.set(button.entryId, true);
        });
    }
    let taskbarDestroyed = false;
    taskbar.connect('destroy', () => {
        taskbarDestroyed = true;
    });

    await disableExtension();
    assert(taskbarDestroyed, 'taskbar container must be destroyed on disable');
    for (const [id, destroyed] of buttonDestroyed)
        assert(destroyed, `button ${id} must be destroyed on disable`);
    assert(!(ROLE in Main.panel.statusArea),
        'indicator must be removed from the panel');
    assert(Main.panel.height === baselinePanelHeight,
        'panel height must remain unchanged after disable');

    // Mutating remaining windows while disabled must not touch destroyed
    // actors or throw through stale signal handlers.
    gammaWindow.activate(global.get_current_time());
    await Scripting.sleep(200);

    // Re-enable renders the remaining windows again.
    await enableExtension();
    objects = getObjects();
    tracker = objects.tracker;
    order = objects.order;
    taskbar = objects.taskbar;
    await waitFor(() => taskbar.get_n_children() === 3,
        're-enable renders remaining windows');
    assertRendered(taskbar, order, 'after re-enable');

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
