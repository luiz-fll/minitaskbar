import Gio from 'gi://Gio';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';
import {ExtensionState} from 'resource:///org/gnome/shell/misc/extensionUtils.js';

const UUID = 'minitaskbar@luiz-fll.github.io';
const ROLE = 'gnome-minitaskbar';
const TIMEOUT_MS = 7000;
const POLL_MS = 50;

const ALPHA_TITLE = 'P5 A';
const ALPHA_LONG_TITLE =
    'Phase5 Alpha with an extremely long window title that must scroll continuously';
const GAMMA_TITLE =
    'Phase5 Gamma with a very long title that certainly exceeds the viewport width';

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
        throw new Error(`Phase 5 assertion failed: ${message}`);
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
        `Phase 5 assertion failed: timed out waiting for ${description}${detail}`);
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

    const baselinePanelHeight = Main.panel.height;
    assert(baselinePanelHeight > 0, 'panel height should be positive');

    await disableExtension();

    const alphaProc = spawnClient(
        '--title', ALPHA_TITLE,
        '--alt-title', ALPHA_LONG_TITLE);
    const alphaWindow = await waitForWindowByTitle(ALPHA_TITLE);
    spawnClient('--title', 'P5 B');
    const betaWindow = await waitForWindowByTitle('P5 B');
    spawnClient('--title', GAMMA_TITLE);
    const gammaWindow = await waitForWindowByTitle(GAMMA_TITLE);
    await Scripting.sleep(200);

    await enableExtension();
    let {tracker, taskbar} = getObjects();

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
    // Focused pill with a short title: fixed viewport, no scrolling
    // ---------------------------------------------------------------------
    alphaWindow.activate(global.get_current_time());
    await waitFor(() => tracker.focusedEntry?.id === alphaEntry.id,
        'Alpha focused');
    await waitFor(() => alphaButton.marquee.visible,
        'Alpha title viewport visible when focused');

    assert(alphaButton.has_style_class_name('gnome-minitaskbar-pill'),
        'focused button must carry the pill style class');
    assert(alphaButton.has_style_pseudo_class('checked'),
        'focused button must keep the checked state');
    assert(!alphaButton.marquee.scrolling,
        'short focused title must not scroll');
    assert(!alphaButton.marquee.fadesVisible,
        'short focused title must not fade its edges');
    assert(alphaButton.marquee.text === ALPHA_TITLE,
        'title viewport must contain the focused window title');
    assert(alphaButton.marquee.viewportWidth ===
        Math.round(alphaButton.iconSize * 4),
    'title viewport must be four icon widths');
    assert(alphaButton.iconActor !== null,
        'focused pill must still contain the application icon');
    assert(alphaButton.iconActor.get_parent() ===
        alphaButton.marquee.get_parent(),
    'icon and title must share the pill content box');
    assert(!betaButton.marquee.visible && !gammaButton.marquee.visible,
        'only the focused window may show its title viewport');

    await waitFor(() => alphaButton.get_height() === Main.panel.height,
        'focused pill fills the panel height');

    const pillWidth = alphaButton.get_width();
    const pillHeight = alphaButton.get_height();
    assert(alphaButton.get_theme_node().get_background_color().alpha === 0,
        'focused pill highlight must come from the theme shadow, not a background');
    const activities = Main.panel.statusArea.activities;
    const paintedHeight = alphaButton.get_height() -
        2 * alphaButton.get_theme_node().get_border_width(0);
    const activitiesPaintedHeight = activities.get_height() -
        2 * activities.get_theme_node().get_border_width(0);
    assert(paintedHeight === activitiesPaintedHeight,
        `focused pill highlight height ${paintedHeight} must match panel pill ${activitiesPaintedHeight}`);
    assert(pillWidth > alphaButton.iconSize,
        'focused pill must be wider than its icon');
    assert(Main.panel.height === baselinePanelHeight,
        'focus pill must not change panel height');

    // ---------------------------------------------------------------------
    // Long title: marquee runs within the unchanged pill dimensions
    // ---------------------------------------------------------------------
    const alphaMarquee = alphaButton.marquee;
    alphaProc.send_signal(10);
    await waitFor(() => alphaEntry.title === ALPHA_LONG_TITLE,
        'Alpha long title update');
    await waitFor(() => alphaMarquee.scrolling,
        'Alpha marquee scrolling for the long title');

    assert(alphaMarquee.text === ALPHA_LONG_TITLE,
        'marquee text must follow the title change');
    assert(alphaMarquee.fadesVisible,
        'scrolling title must show both edge fades');
    assert(alphaMarquee.fadeWidth > 0,
        'edge fade must have a positive width');
    assert(alphaMarquee.period === alphaMarquee.textWidth + alphaMarquee.gap,
        'marquee period must be text width plus the blank gap');
    assert(alphaButton.get_width() === pillWidth,
        'pill width must not depend on title length');
    assert(alphaButton.get_height() === pillHeight,
        'pill height must not depend on title length');

    const offsetBefore = alphaMarquee.offset;
    await Scripting.sleep(250);
    await Scripting.waitLeisure();
    assert(alphaMarquee.offset > offsetBefore,
        'marquee offset must advance over time');
    assert(alphaMarquee.offset < alphaMarquee.period,
        'marquee offset must stay within one period');

    // ---------------------------------------------------------------------
    // Focus transfer stops the old marquee and starts the new pill
    // ---------------------------------------------------------------------
    betaWindow.activate(global.get_current_time());
    await waitFor(() => tracker.focusedEntry?.id === betaEntry.id,
        'Beta focused');
    await waitFor(() => !alphaMarquee.scrolling &&
        alphaMarquee.offset === 0 && !alphaMarquee.visible,
    'Alpha marquee stopped and hidden after losing focus');
    assert(betaButton.marquee.visible,
        'Beta title viewport visible after receiving focus');
    assert(betaButton.has_style_class_name('gnome-minitaskbar-pill'),
        'Beta must become the pill');
    assert(!betaButton.marquee.scrolling,
        'short Beta title must not scroll');
    assert(!alphaButton.has_style_class_name('gnome-minitaskbar-pill'),
        'Alpha must no longer be the pill');

    gammaWindow.activate(global.get_current_time());
    await waitFor(() => tracker.focusedEntry?.id === gammaEntry.id,
        'Gamma focused');
    await waitFor(() => gammaButton.marquee.scrolling,
        'Gamma marquee scrolling');

    // ---------------------------------------------------------------------
    // Tooltip below the panel for focused and inactive windows
    // ---------------------------------------------------------------------
    gammaButton.showTooltip();
    await Scripting.waitLeisure();
    const gammaTooltip = gammaButton.tooltipActor;
    assert(gammaTooltip !== null,
        'focused window must show a tooltip');
    assert(Main.uiGroup.contains(gammaTooltip),
        'tooltip must live in the shell UI group');
    assert(gammaTooltip.text === GAMMA_TITLE,
        'tooltip must show the complete window title');
    assert(gammaTooltip.has_style_class_name('dash-label'),
        'tooltip must reuse the native dash-label style');
    assert(!gammaTooltip.reactive,
        'tooltip must not intercept pointer events');

    const tooltipNode = gammaTooltip.get_theme_node();
    const tooltipBackground = tooltipNode.get_background_color();
    assert(tooltipBackground.red === 0 &&
        tooltipBackground.green === 0 &&
        tooltipBackground.blue === 0 &&
        tooltipBackground.alpha > 0,
    'native tooltip must have a dark background');
    const tooltipForeground = tooltipNode.get_color('color');
    assert(tooltipForeground.red === 255 &&
        tooltipForeground.green === 255 &&
        tooltipForeground.blue === 255,
    'native tooltip must have white text');

    const monitor = Main.layoutManager.primaryMonitor;
    const [minTooltipWidth, naturalTooltipWidth] =
        gammaTooltip.get_preferred_width(-1);
    assert(naturalTooltipWidth > minTooltipWidth,
        'long title natural width must exceed the padding-only minimum');
    const [tooltipX, tooltipY] = gammaTooltip.get_position();
    const [gammaButtonX] = gammaButton.get_transformed_position();
    const [gammaButtonWidth] = gammaButton.get_transformed_size();
    const expectedTooltipX = Math.max(monitor.x + 4,
        Math.min(gammaButtonX + (gammaButtonWidth - naturalTooltipWidth) / 2,
            monitor.x + monitor.width - naturalTooltipWidth - 4));
    assert(Math.abs(tooltipX - Math.round(expectedTooltipX)) <= 1,
        'tooltip must be centered/clamped using its natural width');
    assert(tooltipX >= monitor.x + 4 &&
        tooltipX + naturalTooltipWidth <= monitor.x + monitor.width - 4,
    'long tooltip must stay inside the monitor');

    const [, panelY] = Main.panel.get_transformed_position();
    const [, panelHeight] = Main.panel.get_transformed_size();
    assert(tooltipY >= panelY + panelHeight,
        'tooltip must appear below the panel');

    gammaButton.hideTooltip();
    await Scripting.waitLeisure();
    assert(!gammaButton.tooltipActor.visible,
        'hiding the tooltip must hide it');

    alphaButton.showTooltip();
    await Scripting.waitLeisure();
    const alphaTooltip = alphaButton.tooltipActor;
    assert(alphaTooltip !== null && alphaTooltip.visible,
        'inactive window must show a tooltip too');
    const [, alphaNaturalWidth] = alphaTooltip.get_preferred_width(-1);
    const [alphaButtonX] = alphaButton.get_transformed_position();
    const [alphaButtonWidth] = alphaButton.get_transformed_size();
    const expectedAlphaX = Math.max(monitor.x + 4,
        Math.min(alphaButtonX + (alphaButtonWidth - alphaNaturalWidth) / 2,
            monitor.x + monitor.width - alphaNaturalWidth - 4));
    const [alphaTooltipX] = alphaTooltip.get_position();
    assert(Math.abs(alphaTooltipX - Math.round(expectedAlphaX)) <= 1,
        'short tooltip must be centered');
    alphaButton.hideTooltip();
    await Scripting.waitLeisure();

    // ---------------------------------------------------------------------
    // Tooltip lifecycle: one persistent actor, tracked hover source
    // ---------------------------------------------------------------------
    const alphaTooltipPersistent = alphaButton.tooltipActor;
    assert(alphaTooltipPersistent !== null,
        'tooltip actor must exist for the button lifetime');
    assert(!alphaTooltipPersistent.visible, 'tooltip must start hidden');

    alphaButton.showTooltip();
    assert(alphaTooltipPersistent.visible,
        'showTooltip must show the persistent actor');
    alphaButton.hideTooltip();
    assert(!alphaTooltipPersistent.visible,
        'hideTooltip must hide without destroying');

    alphaButton.showTooltip();
    assert(alphaButton.tooltipActor === alphaTooltipPersistent,
        'repeated hover must reuse one tooltip actor');
    alphaButton.hideTooltip();
    alphaButton.hideTooltip(); // Repeated hide must be safe.
    assert(alphaButton._tooltipTimeoutId === 0,
        'explicit show/hide must leave no hover timeout behind');

    alphaButton._scheduleTooltip();
    assert(alphaButton._tooltipTimeoutId > 0,
        'hover delay must be a tracked GLib source');
    alphaButton._cancelTooltipTimeout();
    assert(alphaButton._tooltipTimeoutId === 0,
        'hover delay must be cancellable');

    const cachedGradient = alphaMarquee._getFadeGradient(64);
    assert(alphaMarquee._getFadeGradient(64) === cachedGradient,
        'fade gradient must be reused for unchanged dimensions');
    assert(alphaMarquee._getFadeGradient(63) !== cachedGradient,
        'fade gradient must be invalidated when width changes');

    // ---------------------------------------------------------------------
    // C-side actor destruction stops the marquee timeline
    // ---------------------------------------------------------------------
    // A parent destroy goes through Clutter's C lifecycle and bypasses JS
    // destroy() overrides; cleanup must still run from the destroy signal.
    const MarqueeClass = alphaMarquee.constructor;
    const marqueeParent = new St.Widget();
    Main.uiGroup.add_child(marqueeParent);
    const standaloneMarquee = new MarqueeClass({
        width: 48,
        height: 16,
        gap: 12,
        speed: 30,
        fadeWidth: 8,
    });
    marqueeParent.add_child(standaloneMarquee);
    standaloneMarquee.setText(
        'A standalone marquee title that is certainly wider than the viewport');
    standaloneMarquee.setScrollingEnabled(true);
    await waitFor(() => standaloneMarquee.scrolling,
        'standalone marquee scrolling');

    marqueeParent.destroy();
    assert(standaloneMarquee._destroyed,
        'destroy signal must mark the marquee destroyed');
    assert(!standaloneMarquee.scrolling,
        'C-side parent destruction must stop the marquee timeline');
    assert(standaloneMarquee.offset === 0,
        'destroyed marquee must reset its offset');

    // ---------------------------------------------------------------------
    // Teardown stops the marquee and destroys the tooltip
    // ---------------------------------------------------------------------
    gammaButton.showTooltip();
    const gammaTooltipBeforeDisable = gammaButton.tooltipActor;
    let tooltipDestroyed = false;
    gammaTooltipBeforeDisable.connect('destroy', () => {
        tooltipDestroyed = true;
    });
    gammaButton._scheduleTooltip();
    assert(gammaButton._tooltipTimeoutId > 0,
        'teardown test requires a pending hover timeout');

    const gammaMarquee = gammaButton.marquee;
    assert(gammaMarquee.scrolling,
        'marquee must be active before disable');

    let gammaButtonDestroyed = false;
    gammaButton.connect('destroy', () => {
        gammaButtonDestroyed = true;
    });

    await disableExtension();
    assert(gammaButtonDestroyed,
        'window button must be destroyed on disable');
    assert(gammaButton._tooltipTimeoutId === 0,
        'destroy must cancel the pending hover timeout');
    assert(tooltipDestroyed,
        'destroy must destroy the tooltip actor');
    assert(gammaButton.tooltipActor === null,
        'destroy must clear the tooltip reference');
    assert(!gammaMarquee.scrolling,
        'marquee timeout must be stopped on disable');
    assert(gammaMarquee.offset === 0,
        'marquee offset must reset on disable');
    assert(Main.panel.height === baselinePanelHeight,
        'panel height must be unchanged after disable');

    // ---------------------------------------------------------------------
    // Re-enable recreates the pill and restarts the marquee
    // ---------------------------------------------------------------------
    await enableExtension();
    ({tracker, taskbar} = getObjects());
    await waitFor(() => taskbar.get_n_children() === 3,
        're-enable renders all windows');

    const newGammaButton = taskbar.buttons.find(
        button => button.entry.window === gammaWindow);
    assert(newGammaButton, 're-enable must recreate the Gamma button');

    gammaWindow.activate(global.get_current_time());
    await waitFor(() => newGammaButton.marquee.scrolling,
        'marquee restarts after re-enable');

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
