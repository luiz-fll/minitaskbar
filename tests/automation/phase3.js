import Gio from 'gi://Gio';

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
        throw new Error(`Phase 3 assertion failed: ${message}`);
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
        `Phase 3 assertion failed: timed out waiting for ${description}${detail}`);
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

function getModel() {
    const extension = getExtension();
    const tracker = extension.stateObj?.windowTracker ?? null;
    const order = extension.stateObj?.windowOrder ?? null;
    assert(tracker, 'extension does not expose an active window tracker');
    assert(order, 'extension does not expose an active window order');
    return {tracker, order};
}

function findWindowByTitle(title) {
    return global.display.list_all_windows()
        .find(window => window.get_title() === title) ?? null;
}

async function waitForWindowByTitle(title) {
    return waitFor(() => findWindowByTitle(title),
        `Meta.Window titled "${title}"`);
}

function titles(order) {
    return order.entries.map(entry => entry.title);
}

function ids(order) {
    return order.entries.map(entry => entry.id);
}

function assertOrder(order, expectedEntries, label) {
    const actual = order.entries;
    assert(actual.length === expectedEntries.length,
        `${label}: expected ${expectedEntries.length} entries, got ${actual.length}`);
    for (let index = 0; index < expectedEntries.length; index++) {
        const expected = expectedEntries[index];
        const expectedId = typeof expected === 'number' ? expected : expected.id;
        assert(actual[index].id === expectedId,
            `${label}: index ${index} expected id ${expectedId}, got ${actual[index].id}`);
        assert(order.getEntryById(expectedId) === actual[index],
            `${label}: lookup by id must match entry at index ${index}`);
        assert(order.indexOf(expectedId) === index,
            `${label}: indexOf must match entry position ${index}`);
    }
    assert(new Set(actual.map(entry => entry.id)).size === actual.length,
        `${label}: order contains duplicate ids`);
}

function attachOrderLog(order) {
    const log = {
        added: [],
        removed: [],
        moved: [],
        leftExpansions: [],
        clear() {
            this.added.length = 0;
            this.removed.length = 0;
            this.moved.length = 0;
            this.leftExpansions.length = 0;
        },
    };

    order.connect('window-added', (_order, entry, index) => {
        log.added.push({id: entry.id, index});
    });
    order.connect('window-removed', (_order, entry, index) => {
        log.removed.push({id: entry.id, index});
    });
    order.connect('window-moved', (_order, entry, oldIndex, newIndex) => {
        log.moved.push({id: entry.id, oldIndex, newIndex});
    });
    order.connect('left-expansion-applied',
        (_order, entry, oldIndex, newIndex, displaced) => {
            log.leftExpansions.push({
                id: entry.id,
                oldIndex,
                newIndex,
                displacedIds: displaced.map(item => item.id),
            });
        });

    return log;
}

async function runScenario() {
    assert(Main.panel, 'GNOME Shell top panel is unavailable');
    await Scripting.waitLeisure();
    await waitForState(ExtensionState.ACTIVE, 'initial enable');

    // ---------------------------------------------------------------------
    // Pre-existing windows seeded in stable sequence order
    // ---------------------------------------------------------------------
    await disableExtension();

    const alphaProc = spawnClient('--title', 'Phase3 Alpha');
    const alphaWindow = await waitForWindowByTitle('Phase3 Alpha');
    const betaProc = spawnClient('--title', 'Phase3 Beta');
    const betaWindow = await waitForWindowByTitle('Phase3 Beta');
    const gammaProc = spawnClient('--title', 'Phase3 Gamma');
    const gammaWindow = await waitForWindowByTitle('Phase3 Gamma');
    const deltaProc = spawnClient('--title', 'Phase3 Delta');
    const deltaWindow = await waitForWindowByTitle('Phase3 Delta');
    // Let Wayland management settle so all four are pre-existing.
    await Scripting.sleep(200);

    await enableExtension();
    let {tracker, order} = getModel();
    assert(tracker.active && order.active,
        'tracker and order must be active after enable');
    await waitFor(() => order.length === 4,
        'initial order seeded with four pre-existing windows');

    const alphaEntry = tracker.getEntry(alphaWindow);
    const betaEntry = tracker.getEntry(betaWindow);
    const gammaEntry = tracker.getEntry(gammaWindow);
    const deltaEntry = tracker.getEntry(deltaWindow);
    assert(alphaEntry && betaEntry && gammaEntry && deltaEntry,
        'all pre-existing windows must have tracker entries');
    assertOrder(order, [alphaEntry, betaEntry, gammaEntry, deltaEntry],
        'initial stable-sequence order');
    assert(alphaEntry.stableSequence < betaEntry.stableSequence &&
        betaEntry.stableSequence < gammaEntry.stableSequence &&
        gammaEntry.stableSequence < deltaEntry.stableSequence,
    'initial order must match ascending stable sequence');
    assert(titles(order).join(',') === 'Phase3 Alpha,Phase3 Beta,' +
        'Phase3 Gamma,Phase3 Delta',
    'initial taskbar order must follow window creation order');
    let events = attachOrderLog(order);
    assert(events.added.length === 0,
        'initial seeding must not emit window-added before listeners attach');

    // ---------------------------------------------------------------------
    // Open appends, close removes and shifts
    // ---------------------------------------------------------------------
    const epsilonProc = spawnClient('--title', 'Phase3 Epsilon');
    const epsilonWindow = await waitForWindowByTitle('Phase3 Epsilon');
    await waitFor(() => order.length === 5 &&
        order.entries[4]?.window === epsilonWindow,
    'new window appended to order');
    const epsilonEntry = tracker.getEntry(epsilonWindow);
    assert(epsilonEntry, 'new window must have a tracker entry');
    assertOrder(order, [alphaEntry, betaEntry, gammaEntry, deltaEntry,
        epsilonEntry], 'new window appended at end');
    assert(events.added.length === 1 &&
        events.added[0].id === epsilonEntry.id &&
        events.added[0].index === 4,
    'new window must emit one window-added at the final index');

    events.clear();
    stopClient(betaProc);
    await waitFor(() => !order.entries.some(
        entry => entry.id === betaEntry.id) && order.length === 4,
    'closed window removed from order');
    assertOrder(order, [alphaEntry, gammaEntry, deltaEntry, epsilonEntry],
        'remaining entries shift after close');
    assert(events.removed.length === 1 &&
        events.removed[0].id === betaEntry.id &&
        events.removed[0].index === 1,
    'closing an entry must emit window-removed with its old index');

    // ---------------------------------------------------------------------
    // Focus changes do not reorder; overflow activation moves to front
    // ---------------------------------------------------------------------
    const orderBeforeFocus = ids(order);
    gammaWindow.activate(global.get_current_time());
    await waitFor(() => tracker.focusedEntry?.id === gammaEntry.id,
        'Gamma focused for ordering test');
    assert(ids(order).join(',') === orderBeforeFocus.join(','),
        'focus change alone must preserve order');
    assert(events.moved.length === 0,
        'focus change must not emit window-moved');

    events.clear();
    assert(order.moveToFront(epsilonEntry.id),
        'overflow activation must move its window to front');
    assertOrder(order, [epsilonEntry, alphaEntry, gammaEntry, deltaEntry],
        'overflow activation moves window to first position');
    assert(events.moved.length === 1 &&
        events.moved[0].id === epsilonEntry.id &&
        events.moved[0].oldIndex === 3 &&
        events.moved[0].newIndex === 0,
    'move to front must emit exactly one window-moved');
    events.clear();
    assert(!order.moveToFront(epsilonEntry.id),
        'moving the first entry to front must be a no-op');
    assert(events.moved.length === 0,
        'no-op move must not emit window-moved');

    // ---------------------------------------------------------------------
    // Persistent leftward pill expansion and manual drag reordering
    // ---------------------------------------------------------------------
    events.clear();
    assert(order.displaceForLeftExpansion(gammaEntry.id, 1),
        'leftward expansion with one preceding item must reorder');
    assertOrder(order, [epsilonEntry, gammaEntry, deltaEntry, alphaEntry],
        'left expansion displaces preceding item behind remaining suffix');
    assert(events.leftExpansions.length === 1 &&
        events.leftExpansions[0].id === gammaEntry.id &&
        events.leftExpansions[0].oldIndex === 2 &&
        events.leftExpansions[0].newIndex === 1 &&
        events.leftExpansions[0].displacedIds.join(',') ===
            `${alphaEntry.id}`,
    'left expansion must emit one event describing displacement');

    assert(!order.displaceForLeftExpansion(epsilonEntry.id, 1),
        'left expansion of first item must be a no-op');
    assert(!order.displaceForLeftExpansion(gammaEntry.id, 0),
        'zero displacement must be a no-op');

    events.clear();
    assert(order.moveToIndex(alphaEntry.id, 0),
        'drag reorder to front must succeed');
    assertOrder(order, [alphaEntry, epsilonEntry, gammaEntry, deltaEntry],
        'drag reorder moves entry to requested index');
    assert(events.moved.length === 1 &&
        events.moved[0].oldIndex === 3 &&
        events.moved[0].newIndex === 0,
    'drag reorder must emit one window-moved');

    events.clear();
    assert(!order.moveToIndex(alphaEntry.id, 0),
        'moving an entry to its current index must be a no-op');
    assert(!order.moveToIndex(alphaEntry.id, -1),
        'negative target index must be rejected');
    assert(!order.moveToIndex(alphaEntry.id, order.length),
        'target index at length must be rejected');
    assert(!order.moveToIndex(-12345, 0),
        'unknown window id must be rejected');
    assertOrder(order, [alphaEntry, epsilonEntry, gammaEntry, deltaEntry],
        'rejected moves must not mutate order');
    assert(events.moved.length === 0,
        'rejected moves must not emit events');

    // Multiple displaced entries keep their own relative order and land
    // behind the suffix following the focused window.
    events.clear();
    assert(order.displaceForLeftExpansion(gammaEntry.id, 2),
        'left expansion displacing two items must reorder');
    assertOrder(order, [gammaEntry, deltaEntry, alphaEntry, epsilonEntry],
        'two displaced entries move behind suffix in relative order');
    assert(events.leftExpansions.length === 1 &&
        events.leftExpansions[0].displacedIds.join(',') ===
            `${alphaEntry.id},${epsilonEntry.id}`,
    'multiple displaced entries must preserve relative order');

    // Counts larger than the focused index are clamped to the preceding set.
    events.clear();
    const zetaProc = spawnClient('--title', 'Phase3 Zeta');
    const zetaWindow = await waitForWindowByTitle('Phase3 Zeta');
    await waitFor(() => order.length === 5 &&
        order.entries[4]?.window === zetaWindow,
    'Zeta appended after reordered sequence');
    const zetaEntry = tracker.getEntry(zetaWindow);
    assertOrder(order, [gammaEntry, deltaEntry, alphaEntry, epsilonEntry,
        zetaEntry], 'new window still appends after prior reordering');
    assert(order.displaceForLeftExpansion(zetaEntry.id, 99),
        'oversized left expansion count must clamp to available preceding items');
    assertOrder(order, [zetaEntry, gammaEntry, deltaEntry, alphaEntry,
        epsilonEntry], 'clamped displacement moves all preceding items');
    assert(events.leftExpansions[
        events.leftExpansions.length - 1].displacedIds.join(',') ===
        `${gammaEntry.id},${deltaEntry.id},${alphaEntry.id},${epsilonEntry.id}`,
    'clamped displacement must preserve all displaced entries in order');
    stopClient(zetaProc);
    await waitFor(() => order.length === 4 &&
        !order.entries.some(entry => entry.id === zetaEntry.id),
    'Zeta removed from reordered sequence');
    assertOrder(order, [gammaEntry, deltaEntry, alphaEntry, epsilonEntry],
        'remove after reordering shifts remaining entries');

    // ---------------------------------------------------------------------
    // Authoritative model teardown and persisted-order restore
    // ---------------------------------------------------------------------
    const oldOrder = order;
    const oldTracker = tracker;
    await disableExtension();
    assert(getExtension().stateObj?.windowOrder === null,
        'disable must clear extension windowOrder reference');
    assert(getExtension().stateObj?.windowTracker === null,
        'disable must clear extension windowTracker reference');
    assert(!oldOrder.active && oldOrder.length === 0 &&
        oldOrder.entries.length === 0,
    'disable must clear the ordering model');
    assert(!oldTracker.active && oldTracker.windowCount === 0,
        'disable must clear the tracker after the order');
    assert(!oldOrder.moveToFront(gammaEntry.id) &&
        !oldOrder.moveToIndex(alphaEntry.id, 0) &&
        !oldOrder.displaceForLeftExpansion(alphaEntry.id, 1),
    'a destroyed order must reject mutations');
    oldOrder.destroy(); // Must be safe and idempotent.

    await enableExtension();
    ({tracker, order} = getModel());
    await waitFor(() => order.length === 4,
        're-enable seeds remaining windows');
    assert(order.entries.map(entry => entry.id).join(',') ===
        [gammaEntry, deltaEntry, alphaEntry, epsilonEntry]
            .map(entry => entry.id).join(','),
    're-enable must restore the order persisted before disable');

    // Stale and duplicate persisted ids are ignored while the known ids keep
    // their saved relative order and newly discovered entries append.
    const settings = getExtension().stateObj.getSettings();
    settings.set_strv('window-order', [
        '999999',
        String(gammaEntry.id),
        String(gammaEntry.id),
        String(alphaEntry.id),
    ]);
    await disableExtension();
    await enableExtension();
    ({tracker, order} = getModel());
    await waitFor(() => order.length === 4,
        're-enable with reconciled persisted order');
    assert(order.entries.map(entry => entry.id).join(',') ===
        [gammaEntry, alphaEntry, deltaEntry, epsilonEntry]
            .map(entry => entry.id).join(','),
    'stale ids must be dropped, duplicates ignored, unknown entries appended');
    settings.set_strv('window-order', []);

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
