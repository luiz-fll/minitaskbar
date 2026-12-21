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
        throw new Error(`Phase 9 assertion failed: ${message}`);
}

function nearly(first, second, tolerance = 0.01) {
    return Math.abs(first - second) <= tolerance;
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
        `Phase 9 assertion failed: timed out waiting for ${description}${detail}`);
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

async function runScenario() {
    assert(Main.panel, 'GNOME Shell top panel is unavailable');
    await Scripting.waitLeisure();
    await waitForState(ExtensionState.ACTIVE, 'initial enable');

    await disableExtension();

    spawnClient(
        '--title', 'P9 A',
        '--alt-title', 'P9 Alpha with a long title that scrolls');
    const alphaWindow = await waitForWindowByTitle('P9 A');
    const betaProc = spawnClient('--title', 'P9 B');
    const betaWindow = await waitForWindowByTitle('P9 B');
    spawnClient('--title', 'P9 C');
    const gammaWindow = await waitForWindowByTitle('P9 C');
    await Scripting.sleep(200);

    await enableExtension();
    const {tracker, order, taskbar} = getObjects();

    const alphaEntry = tracker.getEntry(alphaWindow);
    const betaEntry = tracker.getEntry(betaWindow);
    const gammaEntry = tracker.getEntry(gammaWindow);
    assert(alphaEntry && betaEntry && gammaEntry,
        'all windows must have tracker entries');

    const alphaButton = await waitFor(() =>
        taskbar.getButtonById(alphaEntry.id), 'Alpha button');
    const betaButton = await waitFor(() =>
        taskbar.getButtonById(betaEntry.id), 'Beta button');
    const gammaButton = await waitFor(() =>
        taskbar.getButtonById(gammaEntry.id), 'Gamma button');
    const alphaMarquee = alphaButton.marquee;
    const betaMarquee = betaButton.marquee;
    const gammaMarquee = gammaButton.marquee;

    // ---------------------------------------------------------------------
    // Pill expansion and retraction are animated
    // ---------------------------------------------------------------------
    assert(!alphaMarquee.visible, 'inactive title viewport must be hidden');

    let sawExpand = false;
    let expandSignal = tracker.connect('window-changed',
        (_tracker, entry, property) => {
            if (property === 'focused' && entry.id === alphaEntry.id &&
                entry.focused) {
                sawExpand = alphaMarquee.get_transition('width') !== null ||
                    alphaMarquee.width < alphaMarquee.viewportWidth;
            }
        });

    alphaWindow.activate(global.get_current_time());
    await waitFor(() =>
        nearly(alphaMarquee.width, alphaMarquee.viewportWidth) &&
        alphaMarquee.visible,
    'pill expands to its fixed width');
    tracker.disconnect(expandSignal);
    assert(sawExpand, 'pill expansion must be animated');

    let sawRetract = false;
    const retractSignal = tracker.connect('window-changed',
        (_tracker, entry, property) => {
            if (property === 'focused' && entry.id === alphaEntry.id &&
                !entry.focused) {
                sawRetract = sawRetract || alphaMarquee.width > 0;
            }
        });

    betaWindow.activate(global.get_current_time());
    await waitFor(() => !alphaMarquee.visible &&
        nearly(alphaMarquee.width, 0),
    'pill retracts to zero width');
    tracker.disconnect(retractSignal);
    assert(sawRetract, 'pill retraction must start from an expanded width');
    assert(!alphaButton.has_style_class_name('gnome-minitaskbar-pill'),
        'pill style must be removed after retraction');

    // ---------------------------------------------------------------------
    // Rapid focus changes converge without lingering transitions
    // ---------------------------------------------------------------------
    for (let iteration = 0; iteration < 6; iteration++) {
        const window = iteration % 2 === 0 ? alphaWindow : betaWindow;
        window.activate(global.get_current_time());
        await Scripting.sleep(25);
    }

    gammaWindow.activate(global.get_current_time());
    await waitFor(() => gammaEntry.focused,
        'Gamma focused after rapid changes');
    await waitFor(() =>
        nearly(gammaMarquee.width, gammaMarquee.viewportWidth) &&
        nearly(alphaMarquee.width, 0) &&
        nearly(betaMarquee.width, 0),
    'rapid focus changes converge to one pill');
    assert(alphaMarquee.get_transition('width') === null &&
        betaMarquee.get_transition('width') === null &&
        gammaMarquee.get_transition('width') === null,
    'no width transitions may remain after convergence');

    // Animation accounting is identity-based: a stale completion from a
    // reset animation must not settle a newer one.
    gammaButton._resetAnimations();
    let settledCount = 0;
    const settledSignal = gammaButton.connect('animation-settled',
        () => settledCount++);
    const staleToken = gammaButton._beginAnimation();
    gammaButton._resetAnimations();
    const currentToken = gammaButton._beginAnimation();
    gammaButton._endAnimation(staleToken);
    assert(gammaButton._animationTokens.has(currentToken),
        'stale animation completion must not remove the newer animation');
    assert(settledCount === 1,
        'settled must not be emitted while the newer animation is running');
    gammaButton._endAnimation(currentToken);
    assert(settledCount === 2,
        'settled must be emitted when the current animation completes');
    gammaButton.disconnect(settledSignal);

    // ---------------------------------------------------------------------
    // Opening a window grows its icon, then expands a focused pill
    // ---------------------------------------------------------------------
    let openObservation = null;
    const addedSignal = order.connect('window-added', (_order, entry) => {
        const button = taskbar.getButtonById(entry.id);
        if (button && openObservation === null) {
            openObservation = {
                scale: button.scale_x,
                transition: button.get_transition('scale-x') !== null,
            };
        }
    });

    spawnClient('--title', 'P9 D');
    const deltaWindow = await waitForWindowByTitle('P9 D');
    const deltaEntry = await waitFor(() => tracker.getEntry(deltaWindow),
        'Delta tracked');
    const deltaButton = await waitFor(() => taskbar.getButtonById(deltaEntry.id),
        'Delta button');
    order.disconnect(addedSignal);

    assert(openObservation &&
        (openObservation.scale < 1 || openObservation.transition),
    'new window must animate its icon growth');
    await waitFor(() => nearly(deltaButton.scale_x, 1) &&
        deltaButton.opacity === 255,
    'icon growth completes');
    if (deltaEntry.focused) {
        await waitFor(() =>
            nearly(deltaButton.marquee.width,
                deltaButton.marquee.viewportWidth),
        'focused new window expands its pill after growth');
    }

    // ---------------------------------------------------------------------
    // Closing an inactive window shrinks it as an overlay
    // ---------------------------------------------------------------------
    const victimButton = taskbar.getButtonById(betaEntry.id);
    assert(victimButton && !victimButton.entry.focused,
        'close victim must be inactive');
    let victimDestroyed = false;
    victimButton.connect('destroy', () => {
        victimDestroyed = true;
    });

    let closeObservation = null;
    const removedSignal = order.connect('window-removed', (_order, entry) => {
        if (entry.id === betaEntry.id && closeObservation === null) {
            closeObservation = {
                parent: victimButton.get_parent(),
                closingCount: taskbar.closingCount,
            };
        }
    });

    stopClient(betaProc);
    await waitFor(() => tracker.getEntryById(betaEntry.id) === null,
        'Beta removed from tracker');
    order.disconnect(removedSignal);

    assert(closeObservation &&
        closeObservation.parent === Main.uiGroup,
    'closing item must animate as an overlay in the UI group');
    assert(closeObservation.closingCount > 0,
        'closing item must be tracked while animating');
    await waitFor(() => victimDestroyed,
        'closing item destroyed after its animation');
    await waitFor(() => taskbar.closingCount === 0,
        'close animation bookkeeping cleared');

    // ---------------------------------------------------------------------
    // Reordering animates the displacement
    // ---------------------------------------------------------------------
    const reorderId = order.entries[order.entries.length - 1].id;
    const reorderButton = taskbar.getButtonById(reorderId);
    assert(reorderButton?.visible, 'reorder target must be visible');

    let flipObservation = null;
    const movedSignal = order.connect('window-moved', () => {
        if (flipObservation === null) {
            flipObservation = {
                translation: reorderButton.translation_x,
                transition:
                    reorderButton.get_transition('translation-x') !== null,
            };
        }
    });

    assert(order.moveToIndex(reorderId, 0), 'reorder must succeed');
    order.disconnect(movedSignal);

    assert(flipObservation &&
        (flipObservation.transition ||
            Math.abs(flipObservation.translation) > 0),
    'reorder must animate item displacement');
    await waitFor(() => nearly(reorderButton.translation_x, 0),
        'displacement animation settles');

    // ---------------------------------------------------------------------
    // Overflow button transition in and out
    // ---------------------------------------------------------------------
    const batchProc = spawnClient(
        '--title', 'P9 Batch Window', '--count', '9');
    for (let index = 1; index <= 9; index++)
        await waitForWindowByTitle(`P9 Batch Window ${index}`);

    await waitFor(() => taskbar.overflowButton !== null,
        'overflow button appears');
    const overflowButton = taskbar.overflowButton;
    await waitFor(() => overflowButton.opacity === 255 &&
        nearly(overflowButton.scale_x, 1),
    'overflow button transition completes');
    assert(taskbar.overflowEntries.length > 0,
        'some windows must overflow');
    assert(overflowButton.can_focus,
        'the overflow button must be keyboard focusable');

    // A failed panel lookup must not permanently disable overflow: the next
    // successful measurement redistributes again.
    assert(taskbar._getLeftBox() ===
        Main.panel.statusArea[ROLE].container.get_parent(),
    'left box lookup must use the taskbar ancestry');
    const originalLeftBoxLookup = taskbar._getLeftBox;
    taskbar._getLeftBox = () => null;
    taskbar._queueLayoutUpdate();
    await waitFor(() => taskbar.availableWidth === -1,
        'width unavailable while the panel box lookup fails');
    taskbar._getLeftBox = originalLeftBoxLookup;
    taskbar._queueLayoutUpdate();
    await waitFor(() => taskbar.availableWidth > 0,
        'width and overflow recover after the lookup succeeds again');

    stopClient(batchProc);
    await waitFor(() => taskbar.overflowButton === null,
        'overflow button no longer needed');
    await waitFor(() => overflowButton.get_parent() === null,
        'overflow button fade-out removes the actor');
    await waitFor(() => taskbar.closingCount === 0,
        'all close animations finish after mass removal');

    // ---------------------------------------------------------------------
    // Rapid layout requests coalesce into one source
    // ---------------------------------------------------------------------
    await waitFor(() => taskbar._layoutSourceId === 0 &&
        taskbar._animationIds.size === 0,
    'layout and animations idle before scheduling test');
    taskbar._queueLayoutUpdate();
    const pendingLayoutSource = taskbar._layoutSourceId;
    assert(pendingLayoutSource > 0, 'layout update must be scheduled');
    taskbar._queueLayoutUpdate();
    assert(taskbar._layoutSourceId === pendingLayoutSource,
        'redundant layout requests must share one idle source');
    await waitFor(() => taskbar._layoutSourceId === 0,
        'coalesced layout source runs and clears');

    // ---------------------------------------------------------------------
    // Teardown while an animation is active
    // ---------------------------------------------------------------------
    alphaWindow.activate(global.get_current_time());
    await Scripting.sleep(30);
    taskbar._queueLayoutUpdate();
    await disableExtension();

    assert(!(ROLE in Main.panel.statusArea),
        'indicator must be removed from the panel');
    assert(taskbar.closingCount === 0,
        'no closing animations may survive disable');
    assert(taskbar._layoutSourceId === 0 && !taskbar._layoutPending,
        'teardown must cancel pending layout work');
    assert(Main.uiGroup.get_children().every(child =>
        !child.name?.startsWith('gnome-minitaskbar-window-')),
    'no taskbar window actors may remain in the UI group');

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
