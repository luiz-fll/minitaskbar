import Gio from 'gi://Gio';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';
import {ExtensionState} from 'resource:///org/gnome/shell/misc/extensionUtils.js';

const UUID = 'minitaskbar@luiz-fll.github.io';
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
        throw new Error(`Phase 2 assertion failed: ${message}`);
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
        `Phase 2 assertion failed: timed out waiting for ${description}${detail}`);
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

function getTracker() {
    const extension = getExtension();
    const tracker = extension.stateObj?.windowTracker ?? null;
    assert(tracker, 'extension does not expose an active window tracker');
    return tracker;
}

function findWindowByTitle(title) {
    return global.display.list_all_windows()
        .find(window => window.get_title() === title) ?? null;
}

async function waitForWindowByTitle(title) {
    return waitFor(() => findWindowByTitle(title),
        `Meta.Window titled "${title}"`);
}

async function waitForEntry(tracker, window, description) {
    assert(window, `${description}: window is null`);
    return waitFor(() => tracker.getEntry(window), description);
}

function attachEventLog(tracker) {
    const log = {
        added: [],
        removed: [],
        changed: [],
        focusChanges: [],
        workspaceChanges: [],
        activeWorkspaceChanges: [],
        clear() {
            this.added.length = 0;
            this.removed.length = 0;
            this.changed.length = 0;
            this.focusChanges.length = 0;
            this.workspaceChanges.length = 0;
            this.activeWorkspaceChanges.length = 0;
        },
    };

    tracker.connect('window-added', (_tracker, entry) => {
        log.added.push({id: entry.id, title: entry.title});
    });
    tracker.connect('window-removed', (_tracker, entry) => {
        log.removed.push({id: entry.id, title: entry.title});
    });
    tracker.connect('window-changed', (_tracker, entry, property) => {
        log.changed.push({id: entry.id, property});
    });
    tracker.connect('focused-window-changed', (_tracker, newEntry, oldEntry) => {
        log.focusChanges.push({
            newId: newEntry?.id ?? null,
            oldId: oldEntry?.id ?? null,
        });
    });
    tracker.connect('workspaces-changed', () => {
        log.workspaceChanges.push(true);
    });
    tracker.connect('active-workspace-changed', (_tracker, workspace) => {
        log.activeWorkspaceChanges.push(workspace?.index() ?? null);
    });

    return log;
}

function uniqueEntryIds(tracker) {
    return new Set(tracker.entries.map(entry => entry.id));
}

function assertNoDuplicateEntries(tracker, label) {
    const entries = tracker.entries;
    const ids = entries.map(entry => entry.id);
    assert(new Set(ids).size === ids.length,
        `${label}: tracker contains duplicate window ids`);
    assert(uniqueEntryIds(tracker).size === tracker.windowCount,
        `${label}: window count does not match unique entries`);
}

async function runScenario() {
    assert(Main.panel, 'GNOME Shell top panel is unavailable');
    await Scripting.waitLeisure();
    await waitForState(ExtensionState.ACTIVE, 'initial enable');

    // ---------------------------------------------------------------------
    // Initial state and existing-window discovery
    // ---------------------------------------------------------------------
    let tracker = getTracker();
    assert(tracker.active, 'initial tracker must be active');
    assert(tracker.windowCount === 0,
        'headless test should start with no tracked windows');

    await disableExtension();
    const disabledTracker = getExtension().stateObj.windowTracker;
    assert(disabledTracker === null,
        'disable must clear the extension tracker reference');
    assert(!tracker.active, 'disabled tracker must be inactive');
    assert(tracker.windowCount === 0,
        'disabled tracker must clear its entries');

    const alphaProc = spawnClient(
        '--title', 'Phase2 Alpha',
        '--alt-title', 'Phase2 Alpha Renamed');
    const alphaWindow = await waitForWindowByTitle('Phase2 Alpha');
    // Let the Wayland surface stabilize before enabling the extension so the
    // window is truly pre-existing at enable time.
    await Scripting.sleep(200);

    await enableExtension();
    tracker = getTracker();
    assert(tracker.active, 're-enabled tracker must be active');
    let events = attachEventLog(tracker);

    const alphaEntry = await waitForEntry(
        tracker, alphaWindow, 'existing Alpha window discovered on enable');
    assert(alphaEntry.id === alphaWindow.get_id(),
        'entry id must match Meta window id');
    assert(alphaEntry.window === alphaWindow,
        'entry must reference the Meta.Window');
    assert(alphaEntry.stableSequence >= 0,
        'entry must expose a stable sequence');
    assert(tracker.getEntry(alphaWindow) === alphaEntry,
        'getEntry must return the tracked entry');
    assert(tracker.getEntryById(alphaEntry.id) === alphaEntry,
        'getEntryById must return the tracked entry');
    assert(tracker.windowCount === 1,
        'existing window must produce exactly one entry');
    assertNoDuplicateEntries(tracker, 'existing window discovery');

    // ---------------------------------------------------------------------
    // Title tracking
    // ---------------------------------------------------------------------
    alphaProc.send_signal(10);
    await waitFor(() => alphaEntry.title === 'Phase2 Alpha Renamed',
        'Alpha title update');
    assert(events.changed.some(event =>
        event.id === alphaEntry.id && event.property === 'title'),
    'title change must emit window-changed(title)');
    assert(events.added.filter(event => event.id === alphaEntry.id).length === 0,
        'title change must not re-add an existing window');

    // ---------------------------------------------------------------------
    // Application association and icon retrieval
    // ---------------------------------------------------------------------
    const shellTracker = Shell.WindowTracker.get_default();
    const expectedApp = shellTracker.get_window_app(alphaWindow);
    assert(alphaEntry.app !== null,
        'entry must expose an application association');
    assert(expectedApp !== null,
        'Shell.WindowTracker should provide an app for the test window');
    assert(alphaEntry.appId === expectedApp.get_id(),
        'entry app id must match Shell.WindowTracker association');
    assert(typeof alphaEntry.appName === 'string' &&
        alphaEntry.appName.length > 0,
    'entry must expose an application name');
    assert(alphaEntry.icon !== null,
        'entry must expose an icon');
    assert(typeof alphaEntry.icon.to_string() === 'string',
        'entry icon must be a valid GIcon');
    const iconActor = alphaEntry.createIconTexture(16);
    assert(iconActor !== null,
        'entry must be able to create an icon texture actor');
    iconActor.destroy();

    // Simulated application refresh with an unchanged app id. App/icon
    // replacement is difficult to trigger directly through the public API, so
    // exercise the tracker's coalesced refresh path with stand-in Shell.Apps.
    await Scripting.waitLeisure();
    events.clear();
    const originalGetWindowApp = tracker._getWindowApp;
    const simulatedAppId = alphaEntry.appId;
    const simulatedAppName = alphaEntry.appName;
    let simulatedIcon = Gio.ThemedIcon.new('test-icon-one');
    let simulatedApp = {
        get_id: () => simulatedAppId,
        get_name: () => simulatedAppName,
        get_icon: () => simulatedIcon,
    };

    tracker._getWindowApp = () => simulatedApp;
    // Two synchronous notifications must coalesce into one app event.
    tracker._onTrackedWindowsChanged();
    tracker._onTrackedWindowsChanged();
    await waitFor(() =>
        alphaEntry.app === simulatedApp &&
        events.changed.some(event =>
            event.id === alphaEntry.id && event.property === 'app'),
    'simulated app object refresh');
    await Scripting.waitLeisure();
    assert(events.changed.filter(event =>
        event.id === alphaEntry.id && event.property === 'app').length === 1,
    'tracked-windows-changed refreshes must be coalesced');
    assert(alphaEntry.icon.equal(simulatedIcon),
        'entry must snapshot the refreshed app icon');

    // A changed icon with the same app object and id must also notify.
    events.clear();
    simulatedIcon = Gio.ThemedIcon.new('test-icon-two');
    tracker._onTrackedWindowsChanged();
    await waitFor(() =>
        alphaEntry.icon.equal(simulatedIcon) &&
        events.changed.some(event =>
            event.id === alphaEntry.id && event.property === 'app'),
    'simulated app icon refresh');
    assert(events.changed.filter(event =>
        event.id === alphaEntry.id && event.property === 'app').length === 1,
    'changed icon must emit window-changed(app) once');

    // Refreshing with identical metadata must not emit a spurious event.
    events.clear();
    tracker._onTrackedWindowsChanged();
    await Scripting.sleep(150);
    await Scripting.waitLeisure();
    assert(!events.changed.some(event =>
        event.id === alphaEntry.id && event.property === 'app'),
    'unchanged app metadata must not emit window-changed(app)');

    // A different app object with identical id/name/icon still matters because
    // Shell.App icon actors bind to that object.
    events.clear();
    const replacementApp = {
        get_id: () => simulatedAppId,
        get_name: () => simulatedAppName,
        get_icon: () => simulatedIcon,
    };
    simulatedApp = replacementApp;
    tracker._onTrackedWindowsChanged();
    await waitFor(() =>
        alphaEntry.app === replacementApp &&
        events.changed.some(event =>
            event.id === alphaEntry.id && event.property === 'app'),
    'simulated app object identity replacement');
    assert(events.changed.filter(event =>
        event.id === alphaEntry.id && event.property === 'app').length === 1,
    'new Shell.App object must emit window-changed(app) once');

    tracker._getWindowApp = originalGetWindowApp;
    events.clear();
    tracker._onTrackedWindowsChanged();
    await waitFor(() =>
        alphaEntry.app !== replacementApp &&
        alphaEntry.appId === expectedApp.get_id(),
    'real application association restored');
    await Scripting.waitLeisure();
    assert(events.changed.some(event =>
        event.id === alphaEntry.id && event.property === 'app'),
    'restoring the real app must emit window-changed(app)');

    // ---------------------------------------------------------------------
    // New window creation and deduplication
    // ---------------------------------------------------------------------
    events.clear();
    const betaProc = spawnClient('--title', 'Phase2 Beta');
    const betaWindow = await waitForWindowByTitle('Phase2 Beta');
    const betaEntry = await waitForEntry(
        tracker, betaWindow, 'newly created Beta window tracked');

    assert(betaEntry.id !== alphaEntry.id,
        'windows must have distinct entries');
    assert(tracker.windowCount === 2,
        'two open windows must produce two entries');
    assertNoDuplicateEntries(tracker, 'new window discovery');
    assert(events.added.filter(event => event.id === betaEntry.id).length === 1,
        'new window must be added exactly once');
    assert(events.added.some(event => event.id === betaEntry.id),
        'new window must emit window-added');
    assert(betaEntry.app !== null,
        'new window must be associated with an application');
    assert(betaEntry.icon !== null,
        'new window must have an icon');

    // ---------------------------------------------------------------------
    // Focus tracking
    // ---------------------------------------------------------------------
    events.clear();
    alphaWindow.activate(global.get_current_time());
    await waitFor(() => tracker.focusedEntry?.id === alphaEntry.id,
        'Alpha to receive focus');
    assert(alphaEntry.focused,
        'Alpha entry must be marked focused');
    assert(!betaEntry.focused,
        'unfocused Beta entry must not be marked focused');
    assert(global.display.focus_window?.get_id() === alphaEntry.id,
        'tracker focus must follow Meta.Display.focus_window');
    assert(events.focusChanges.some(event =>
        event.newId === alphaEntry.id),
    'focus change must emit focused-window-changed');

    events.clear();
    betaWindow.activate(global.get_current_time());
    await waitFor(() => tracker.focusedEntry?.id === betaEntry.id,
        'Beta to receive focus');
    assert(betaEntry.focused, 'Beta entry must be marked focused');
    assert(!alphaEntry.focused, 'Alpha entry must no longer be focused');
    assert(global.display.focus_window?.get_id() === betaEntry.id,
        'tracker focus must follow new Meta focus window');

    // ---------------------------------------------------------------------
    // Minimized / maximized state tracking
    // ---------------------------------------------------------------------
    events.clear();
    alphaWindow.minimize();
    await waitFor(() => tracker.getEntry(alphaWindow)?.minimized,
        'Alpha minimized state');
    assert(events.changed.some(event =>
        event.id === alphaEntry.id && event.property === 'minimized'),
    'minimize must emit window-changed(minimized)');

    alphaWindow.unminimize();
    await waitFor(() => !tracker.getEntry(alphaWindow)?.minimized,
        'Alpha restored from minimized state');

    events.clear();
    alphaWindow.maximize();
    await waitFor(() => tracker.getEntry(alphaWindow)?.maximized,
        'Alpha maximized state');
    assert(events.changed.some(event =>
        event.id === alphaEntry.id && event.property === 'maximized'),
    'maximize must emit window-changed(maximized)');

    alphaWindow.unmaximize();
    await waitFor(() => !tracker.getEntry(alphaWindow)?.maximized,
        'Alpha unmaximized state');

    // ---------------------------------------------------------------------
    // Workspace tracking and windows on all workspaces
    // ---------------------------------------------------------------------
    assert(tracker.workspaces.length === tracker.workspaceCount,
        'workspace getter must match workspace count');
    assert(tracker.activeWorkspace !== null,
        'active workspace must be available');
    assert(tracker.activeWorkspaceIndex ===
        global.workspace_manager.get_active_workspace_index(),
    'active workspace index must match Meta workspace manager');

    const activeWorkspace = tracker.activeWorkspace;
    const otherWorkspace = tracker.workspaces.find(
        workspace => workspace.index() !== activeWorkspace.index());
    assert(otherWorkspace,
        'headless test requires at least two workspaces');

    events.clear();
    alphaWindow.change_workspace(otherWorkspace);
    await waitFor(() =>
        tracker.getEntry(alphaWindow)?.workspaceIndex === otherWorkspace.index(),
    'Alpha workspace change');
    assert(!tracker.getEntry(alphaWindow).onAllWorkspaces,
        'moved window must not be marked on-all-workspaces');
    assert(events.changed.some(event =>
        event.id === alphaEntry.id && event.property === 'workspace'),
    'workspace change must emit window-changed(workspace)');
    assert(tracker.windowCount === 2,
        'off-workspace window must remain tracked');

    betaWindow.change_workspace(otherWorkspace);
    await waitFor(() =>
        tracker.getEntry(betaWindow)?.workspaceIndex === otherWorkspace.index(),
    'Beta workspace change');
    assert(tracker.windowCount === 2,
        'multiple off-workspace windows must remain tracked');

    // A workspace reorder keeps the same Meta.Workspace object but changes its
    // index; every affected entry must refresh and emit a workspace change.
    events.clear();
    const reorderedWorkspace = tracker.getEntry(alphaWindow).workspace;
    assert(reorderedWorkspace === otherWorkspace &&
        tracker.getEntry(betaWindow).workspace === reorderedWorkspace,
    'both windows must be on the workspace being reordered');
    const originalWorkspaceIndex = reorderedWorkspace.index();
    const temporaryWorkspaceIndex = originalWorkspaceIndex === 0 ? 1 : 0;
    assert(temporaryWorkspaceIndex < tracker.workspaceCount,
        'headless test needs a second workspace index for reorder');
    global.workspace_manager.reorder_workspace(
        reorderedWorkspace, temporaryWorkspaceIndex);
    await waitFor(() =>
        reorderedWorkspace.index() === temporaryWorkspaceIndex &&
        tracker.getEntry(alphaWindow)?.workspaceIndex ===
            temporaryWorkspaceIndex &&
        tracker.getEntry(betaWindow)?.workspaceIndex ===
            temporaryWorkspaceIndex,
    'workspace reorder refreshes tracked workspace indices');
    assert(tracker.getEntry(alphaWindow).workspace === reorderedWorkspace,
        'workspace reorder must keep the same Meta.Workspace object');
    assert(events.workspaceChanges.length > 0,
        'workspace reorder must emit workspaces-changed');
    assert(events.changed.some(event =>
        event.id === alphaEntry.id && event.property === 'workspace'),
    'workspace reorder must emit window-changed(workspace) for Alpha');
    assert(events.changed.some(event =>
        event.id === betaEntry.id && event.property === 'workspace'),
    'workspace reorder must emit window-changed(workspace) for Beta');

    global.workspace_manager.reorder_workspace(
        reorderedWorkspace, originalWorkspaceIndex);
    await waitFor(() =>
        reorderedWorkspace.index() === originalWorkspaceIndex &&
        tracker.getEntry(alphaWindow)?.workspaceIndex ===
            originalWorkspaceIndex &&
        tracker.getEntry(betaWindow)?.workspaceIndex ===
            originalWorkspaceIndex,
    'workspace order restored');

    events.clear();
    alphaWindow.stick();
    await waitFor(() =>
        tracker.getEntry(alphaWindow)?.onAllWorkspaces &&
        tracker.getEntry(alphaWindow)?.workspace === null,
    'Alpha on-all-workspaces state');
    assert(tracker.getEntry(alphaWindow).workspaceIndex === -1,
        'sticky window workspace index should be -1');
    assert(events.changed.some(event =>
        event.id === alphaEntry.id &&
        event.property === 'on-all-workspaces'),
    'sticky change must emit window-changed(on-all-workspaces)');
    assert(events.changed.some(event =>
        event.id === alphaEntry.id && event.property === 'workspace'),
    'sticky change must emit window-changed(workspace)');
    assert(tracker.windowCount === 2,
        'sticky window must remain tracked');

    // Disable while windows exist, verify silent teardown, and verify that
    // re-enable discovers windows on other workspaces and sticky windows.
    const oldTracker = tracker;
    const oldEventCounts = {
        added: events.added.length,
        removed: events.removed.length,
        changed: events.changed.length,
        focusChanges: events.focusChanges.length,
        workspaceChanges: events.workspaceChanges.length,
        activeWorkspaceChanges: events.activeWorkspaceChanges.length,
    };

    await disableExtension();
    assert(getExtension().stateObj.windowTracker === null,
        'disable must clear tracker reference again');
    assert(!oldTracker.active, 'disabled tracker must be inactive');
    assert(oldTracker.windowCount === 0 &&
        oldTracker.entries.length === 0,
    'disable must clear all tracker entries');
    assert(oldTracker.focusedEntry === null,
        'disable must clear focused entry');
    assert(oldTracker.workspaces.length === 0 &&
        oldTracker.activeWorkspace === null,
    'disable must release workspace references');
    oldTracker.destroy(); // Must be safe and idempotent.

    // Mutating the remaining windows while disabled must not deliver events
    // to the old tracker. Activating the sticky Alpha window avoids switching
    // the active workspace before the active-workspace test below.
    alphaWindow.activate(global.get_current_time());
    betaWindow.minimize();
    betaWindow.unminimize();
    await Scripting.sleep(250);
    assert(events.added.length === oldEventCounts.added &&
        events.removed.length === oldEventCounts.removed &&
        events.changed.length === oldEventCounts.changed &&
        events.focusChanges.length === oldEventCounts.focusChanges &&
        events.workspaceChanges.length === oldEventCounts.workspaceChanges &&
        events.activeWorkspaceChanges.length ===
            oldEventCounts.activeWorkspaceChanges,
    'disabled tracker must not emit events after teardown');

    await enableExtension();
    tracker = getTracker();
    events = attachEventLog(tracker);

    const alphaAfterEnable = await waitForEntry(
        tracker, alphaWindow,
        'sticky Alpha rediscovered after re-enable');
    const betaAfterEnable = await waitForEntry(
        tracker, betaWindow,
        'off-workspace Beta rediscovered after re-enable');

    assert(alphaAfterEnable.id === alphaEntry.id &&
        betaAfterEnable.id === betaEntry.id,
    're-enable must preserve Meta window identity');
    assert(alphaAfterEnable.onAllWorkspaces &&
        alphaAfterEnable.workspace === null &&
        alphaAfterEnable.workspaceIndex === -1,
    'sticky window must be discovered as on all workspaces');
    assert(betaAfterEnable.workspaceIndex === otherWorkspace.index(),
        'window on another workspace must be discovered with its workspace');
    assert(tracker.windowCount === 2,
        're-enable must discover each eligible window once');
    assertNoDuplicateEntries(tracker, 're-enable discovery');

    // Active workspace tracking must work independently of window focus.
    // Compare workspace objects rather than indices because GNOME's dynamic
    // workspaces can remove an empty workspace and renumber the rest.
    const previousActiveWorkspace = tracker.activeWorkspace;
    if (previousActiveWorkspace !== otherWorkspace) {
        otherWorkspace.activate(global.get_current_time());
        await waitFor(() => tracker.activeWorkspace === otherWorkspace,
            'active workspace change to other workspace');
        assert(tracker.activeWorkspace === otherWorkspace,
            'tracker must report the GNOME active workspace');
        assert(tracker.activeWorkspaceIndex ===
            global.workspace_manager.get_active_workspace_index(),
        'active workspace index must match GNOME');
        assert(events.activeWorkspaceChanges.length > 0,
            'active workspace change must emit active-workspace-changed');
    }

    alphaWindow.unstick();
    await waitFor(() =>
        !tracker.getEntry(alphaWindow)?.onAllWorkspaces &&
        tracker.getEntry(alphaWindow)?.workspace !== null,
    'Alpha unstick');
    assert(tracker.getEntry(alphaWindow).workspaceIndex >= 0,
        'unstuck window must belong to a workspace');

    // ---------------------------------------------------------------------
    // Eligibility filtering: transient dialogs, skip-taskbar, window types
    // ---------------------------------------------------------------------
    const gammaProc = spawnClient(
        '--title', 'Phase2 Parent',
        '--transient-title', 'Phase2 Dialog',
        '--modal');
    const parentWindow = await waitForWindowByTitle('Phase2 Parent');
    const dialogWindow = await waitForWindowByTitle('Phase2 Dialog');
    const parentEntry = await waitForEntry(
        tracker, parentWindow, 'dialog parent tracked');
    await waitFor(() =>
        dialogWindow.get_window_type() === Meta.WindowType.MODAL_DIALOG &&
        dialogWindow.is_skip_taskbar(),
    'transient dialog window type and skip-taskbar state');

    assert(!tracker.getEntry(dialogWindow),
        'transient modal dialog must be filtered out');
    assert(!tracker.entries.some(entry =>
        entry.id === dialogWindow.get_id()),
    'filtered dialog must not appear in entries');
    assert(tracker.entries.every(entry =>
        !entry.window.is_skip_taskbar() &&
        !entry.window.is_override_redirect()),
    'tracked entries must exclude skip-taskbar and override-redirect windows');

    // Focusing a transient dialog must keep its taskbar parent focused: the
    // tracker follows the transient chain like Shell.WindowTracker does for
    // the focus app.
    events.clear();
    dialogWindow.activate(global.get_current_time());
    await waitFor(() =>
        global.display.focus_window?.get_id() === dialogWindow.get_id(),
    'transient modal dialog focused by GNOME');
    await waitFor(() => tracker.focusedEntry?.id === parentEntry.id,
        'focused transient resolves to its taskbar parent');
    assert(tracker.focusedWindow?.get_id() === dialogWindow.get_id(),
        'focusedWindow must stay the raw Mutter focus window');
    assert(tracker.entries.every(entry =>
        entry.focused === (tracker.focusedEntry === entry)),
    'exactly one entry may be focused');

    // Closing the focused dialog returns focus to an eligible window.
    dialogWindow.delete(global.get_current_time());
    await waitFor(() => findWindowByTitle('Phase2 Dialog') === null,
        'transient modal dialog closed');
    await waitFor(() =>
        tracker.focusedEntry !== null &&
        tracker.focusedEntry.id ===
            tracker.getEntry(global.display.focus_window)?.id,
    'focus recovered on an eligible window after dialog closure');

    stopClient(gammaProc);
    await waitFor(() =>
        findWindowByTitle('Phase2 Parent') === null &&
        findWindowByTitle('Phase2 Dialog') === null,
    'dialog client windows removed');
    await waitFor(() => tracker.getEntry(parentWindow) === null,
        'parent entry removed with client');

    // Nested transients: a modal dialog inside another modal dialog.
    const nestedProc = spawnClient(
        '--title', 'Phase2 Nested Parent',
        '--transient-title', 'Phase2 Nested Dialog',
        '--nested-transient-title', 'Phase2 Nested Inner',
        '--modal');
    const nestedParentWindow =
        await waitForWindowByTitle('Phase2 Nested Parent');
    const nestedDialogWindow =
        await waitForWindowByTitle('Phase2 Nested Dialog');
    const nestedInnerWindow =
        await waitForWindowByTitle('Phase2 Nested Inner');
    const nestedParentEntry = await waitForEntry(
        tracker, nestedParentWindow, 'nested parent tracked');
    await waitFor(() =>
        nestedInnerWindow.get_window_type() ===
            Meta.WindowType.MODAL_DIALOG &&
        nestedInnerWindow.is_skip_taskbar() &&
        !tracker.getEntry(nestedInnerWindow),
    'nested transient dialog is excluded from the taskbar');

    nestedInnerWindow.activate(global.get_current_time());
    await waitFor(() =>
        global.display.focus_window?.get_id() === nestedInnerWindow.get_id(),
    'nested transient dialog focused by GNOME');
    await waitFor(() => tracker.focusedEntry?.id === nestedParentEntry.id,
        'nested transient resolves through the chain to the taskbar parent');

    // A parent that leaves the taskbar leaves the focused transient
    // unresolved, and restoring the parent reconciles focus again.
    nestedParentWindow.hide_from_window_list();
    await waitFor(() => tracker.getEntry(nestedParentWindow) === null,
        'parent removed from the taskbar');
    await waitFor(() => tracker.focusedEntry === null,
        'focused transient without an eligible parent resolves to null');
    nestedParentWindow.show_in_window_list();
    await waitFor(() => tracker.focusedEntry?.id === nestedParentEntry.id,
        'focus reconciles when the parent returns to the taskbar');

    stopClient(nestedProc);
    await waitFor(() =>
        findWindowByTitle('Phase2 Nested Parent') === null &&
        findWindowByTitle('Phase2 Nested Dialog') === null &&
        findWindowByTitle('Phase2 Nested Inner') === null,
    'nested dialog client windows removed');

    // Dynamic skip-taskbar changes via Shell's hide/show window list API.
    const betaWindowNow = betaWindow;
    const betaEntryNow = await waitForEntry(
        tracker, betaWindowNow, 'Beta tracked before skip toggle');

    // An unresponsive application is still a managed window: is_alive is a
    // ping result, not a managedness flag, so it must not affect eligibility.
    const aliveDescriptor =
        Object.getOwnPropertyDescriptor(betaWindowNow, 'is_alive');
    Object.defineProperty(betaWindowNow, 'is_alive',
        {configurable: true, value: false});
    tracker._reevaluateWindow(betaWindowNow);
    assert(tracker.getEntry(betaWindowNow),
        'unresponsive managed window must remain in the taskbar');
    if (aliveDescriptor)
        Object.defineProperty(betaWindowNow, 'is_alive', aliveDescriptor);
    else
        Reflect.deleteProperty(betaWindowNow, 'is_alive');
    tracker._reevaluateWindow(betaWindowNow);

    events.clear();

    betaWindowNow.hide_from_window_list();
    await waitFor(() => tracker.getEntry(betaWindowNow) === null,
        'Beta removed after hide_from_window_list');
    assert(betaWindowNow.is_skip_taskbar(),
        'hidden window must report skip-taskbar');
    assert(!tracker.entries.some(entry => entry.id === betaEntryNow.id),
        'hidden window must not remain in entries');
    assert(events.removed.some(event => event.id === betaEntryNow.id),
        'hide_from_window_list must emit window-removed');

    events.clear();
    betaWindowNow.show_in_window_list();
    const betaRestored = await waitForEntry(
        tracker, betaWindowNow, 'Beta readded after show_in_window_list');
    assert(betaRestored.id === betaEntryNow.id,
        'restored window must keep the same Meta window id');
    assert(events.added.filter(event => event.id === betaRestored.id).length === 1,
        'show_in_window_list must emit window-added exactly once');
    assertNoDuplicateEntries(tracker, 'skip-taskbar readd');

    // Dynamic window type changes: utility excluded, standalone dialog
    // included, normal restored.
    betaWindowNow.set_type(Meta.WindowType.UTILITY);
    await waitFor(() => tracker.getEntry(betaWindowNow) === null,
        'Beta removed after changing type to UTILITY');
    assert(betaWindowNow.is_skip_taskbar(),
        'utility window must be skip-taskbar');

    betaWindowNow.set_type(Meta.WindowType.DIALOG);
    const dialogTypeEntry = await waitForEntry(
        tracker, betaWindowNow, 'standalone DIALOG eligible');
    assert(dialogTypeEntry.window.get_window_type() === Meta.WindowType.DIALOG,
        'window type should be DIALOG');
    assert(dialogTypeEntry.window.get_transient_for() === null,
        'standalone dialog should have no transient parent');
    assert(!dialogTypeEntry.window.is_skip_taskbar(),
        'standalone dialog should not skip taskbar');

    // A standalone modal dialog has no transient parent and remains eligible.
    betaWindowNow.set_type(Meta.WindowType.MODAL_DIALOG);
    const standaloneModalEntry = await waitForEntry(
        tracker, betaWindowNow, 'standalone MODAL_DIALOG eligible');
    assert(standaloneModalEntry.window.get_window_type() ===
        Meta.WindowType.MODAL_DIALOG,
    'window type should be MODAL_DIALOG');
    assert(standaloneModalEntry.window.get_transient_for() === null,
        'standalone modal dialog should have no transient parent');
    assert(!standaloneModalEntry.window.is_skip_taskbar(),
        'standalone modal dialog should not skip taskbar');
    assert(standaloneModalEntry.id === betaEntryNow.id,
        'standalone modal dialog must keep the same entry identity');

    betaWindowNow.set_type(Meta.WindowType.NORMAL);
    await waitFor(() => {
        const entry = tracker.getEntry(betaWindowNow);
        return entry &&
            betaWindowNow.get_window_type() === Meta.WindowType.NORMAL &&
            !betaWindowNow.is_skip_taskbar();
    }, 'Beta restored to eligible NORMAL window');
    assertNoDuplicateEntries(tracker, 'window-type transitions');

    // ---------------------------------------------------------------------
    // Destroyed focused window and GNOME-selected next focus
    // ---------------------------------------------------------------------
    alphaWindow.activate(global.get_current_time());
    await waitFor(() => tracker.focusedEntry?.id === alphaEntry.id,
        'Alpha focused before closing');
    events.clear();
    stopClient(alphaProc);

    await waitFor(() => tracker.getEntryById(alphaEntry.id) === null,
        'Alpha entry removed after closing window');
    assert(events.removed.filter(event => event.id === alphaEntry.id).length === 1,
        'closing window must emit window-removed exactly once');
    assert(tracker.focusedEntry === null ||
        tracker.focusedEntry.id !== alphaEntry.id,
    'closed entry must not remain focused');

    await waitFor(() => {
        const focusWindow = global.display.focus_window;
        const expectedEntry = focusWindow
            ? tracker.getEntry(focusWindow)
            : null;
        return tracker.focusedEntry === expectedEntry &&
            tracker.entries.every(entry =>
                entry.focused === (tracker.focusedEntry === entry));
    }, 'focused entry and flags follow GNOME focus after destruction');

    // ---------------------------------------------------------------------
    // Final disable cleanup and rediscovery of remaining window
    // ---------------------------------------------------------------------
    const betaFinal = await waitForEntry(
        tracker, betaWindowNow, 'Beta still tracked before final disable');
    events.clear();
    await disableExtension();
    assert(getExtension().stateObj.windowTracker === null,
        'final disable must clear tracker reference');
    assert(!tracker.active && tracker.windowCount === 0 &&
        tracker.focusedEntry === null,
    'final disable must fully reset tracker');

    betaWindowNow.activate(global.get_current_time());
    await Scripting.sleep(200);
    assert(events.added.length === 0 && events.removed.length === 0 &&
        events.changed.length === 0 && events.focusChanges.length === 0,
    'final disabled tracker must not receive signals');

    await enableExtension();
    const finalTracker = getTracker();
    const finalEntry = await waitForEntry(
        finalTracker, betaWindowNow, 'Beta rediscovered on final enable');
    assert(finalEntry.id === betaFinal.id,
        'final re-enable must keep window identity');
    assert(finalTracker.windowCount === 1,
        'final re-enable must discover only the remaining window');
    assertNoDuplicateEntries(finalTracker, 'final re-enable');

    await disableExtension();
    assert(getExtension().stateObj.windowTracker === null,
        'cleanup disable must clear tracker reference');
}

export async function run() {
    try {
        await runScenario();
    } finally {
        stopAllClients();
        // Allow the shell to unmanage client windows before the script exits.
        await Scripting.sleep(150);
        await Scripting.waitLeisure();
    }
}

export function finish() {
    stopAllClients();
}
