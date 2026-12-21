import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';
import {ExtensionState} from 'resource:///org/gnome/shell/misc/extensionUtils.js';

const UUID = 'minitaskbar@luiz-fll.github.io';
const ROLE = 'gnome-minitaskbar';
const TIMEOUT_MS = 5000;
const POLL_MS = 50;

export const METRICS = {};

function assert(condition, message) {
    if (!condition)
        throw new Error(`Phase 1 assertion failed: ${message}`);
}

function getExtension() {
    const extension = Main.extensionManager.lookup(UUID);
    assert(extension, `extension ${UUID} is not loaded`);
    return extension;
}

async function waitForState(expectedState, description) {
    const start = Date.now();
    while (Date.now() - start < TIMEOUT_MS) {
        const extension = getExtension();
        if (extension.state === expectedState) {
            await Scripting.waitLeisure();
            return;
        }
        await Scripting.sleep(POLL_MS);
    }
    throw new Error(
        `Timed out waiting for extension state ${expectedState} (${description})`);
}

async function disableExtension() {
    const {enabled} = getExtension();
    assert(enabled, 'extension should be enabled before disabling it');

    const current = global.settings.get_strv('enabled-extensions');
    global.settings.set_strv(
        'enabled-extensions', current.filter(uuid => uuid !== UUID));

    await waitForState(ExtensionState.INACTIVE, 'disable');
    await Scripting.waitLeisure();
}

async function enableExtension() {
    const current = global.settings.get_strv('enabled-extensions');
    if (!current.includes(UUID))
        global.settings.set_strv('enabled-extensions', [...current, UUID]);

    await waitForState(ExtensionState.ACTIVE, 'enable');
    await Scripting.waitLeisure();
}

function getLeftBox() {
    const activities = Main.panel.statusArea.activities;
    assert(activities, 'activities indicator is unavailable');
    const leftBox = activities.container.get_parent();
    assert(leftBox, 'panel left box is unavailable');
    return leftBox;
}

function verifyIndicatorPosition(label) {
    const indicator = Main.panel.statusArea[ROLE];
    assert(indicator, `${label}: status area entry is missing`);
    assert(indicator.container, `${label}: indicator container is missing`);
    assert(indicator.visible, `${label}: indicator is not visible`);
    assert(indicator.name === ROLE, `${label}: unexpected actor name`);
    assert(indicator.has_style_class_name('gnome-minitaskbar'),
        `${label}: missing taskbar style class`);

    const activities = Main.panel.statusArea.activities;
    const leftBox = getLeftBox();
    const children = leftBox.get_children();
    const activitiesIndex = children.indexOf(activities.container);
    const taskbarIndex = children.indexOf(indicator.container);
    assert(activitiesIndex >= 0, `${label}: activities is not in the left box`);
    assert(taskbarIndex === activitiesIndex + 1,
        `${label}: taskbar index ${taskbarIndex} is not immediately after activities index ${activitiesIndex}`);

    return {
        indicator,
        container: indicator.container,
        menu: indicator.menu,
        leftBox,
        childCount: children.length,
    };
}

function watchDestroy(actor) {
    let destroyed = false;
    actor.connect('destroy', () => {
        destroyed = true;
    });
    return () => destroyed;
}

function verifyNoResidualState(previous, baselineCount, baselineMenuCount, label) {
    assert(!(ROLE in Main.panel.statusArea), `${label}: status area entry remains`);
    assert(!Main.extensionManager._extensionOrder.includes(UUID),
        `${label}: extension remains in enable order`);

    const leftBox = getLeftBox();
    assert(leftBox.get_n_children() === baselineCount,
        `${label}: left panel child count did not return to baseline`);

    const managedMenus = Main.panel.menuManager._menus ?? [];
    assert(managedMenus.length === baselineMenuCount,
        `${label}: menu manager entry count did not return to baseline`);
    assert(!managedMenus.includes(previous.menu),
        `${label}: menu manager still references the destroyed menu`);
}

export async function run() {
    assert(Main.panel, 'GNOME Shell top panel is unavailable');
    await Scripting.waitLeisure();
    await waitForState(ExtensionState.ACTIVE, 'initial enable');

    const first = verifyIndicatorPosition('initial enable');
    const baselineCount = first.childCount - 1;
    const firstIndicatorDestroyed = watchDestroy(first.indicator);
    const firstContainerDestroyed = watchDestroy(first.container);

    await disableExtension();
    assert(firstIndicatorDestroyed(), 'disable must destroy the indicator');
    assert(firstContainerDestroyed(), 'disable must destroy the indicator container');
    const baselineMenuCount = (Main.panel.menuManager._menus ?? []).length;
    verifyNoResidualState(first, baselineCount, baselineMenuCount, 'first disable');
    const panelHeight = Main.panel.height;
    assert(panelHeight > 0, 'panel height should be positive');

    await enableExtension();
    const second = verifyIndicatorPosition('re-enable');
    assert(second.indicator !== first.indicator,
        're-enable should create a fresh indicator');
    assert(second.childCount === first.childCount,
        're-enable should restore the panel child count');
    assert(Main.panel.height === panelHeight,
        'enabling the taskbar must not change panel height');
    const secondIndicatorDestroyed = watchDestroy(second.indicator);
    const secondContainerDestroyed = watchDestroy(second.container);

    await disableExtension();
    assert(secondIndicatorDestroyed(), 'second disable must destroy the indicator');
    assert(secondContainerDestroyed(), 'second disable must destroy the indicator container');
    verifyNoResidualState(second, baselineCount, baselineMenuCount, 'second disable');

    await enableExtension();
    const third = verifyIndicatorPosition('second re-enable');
    assert(third.childCount === first.childCount,
        'second re-enable should restore the panel child count');
    const thirdIndicatorDestroyed = watchDestroy(third.indicator);
    const thirdContainerDestroyed = watchDestroy(third.container);

    await disableExtension();
    assert(thirdIndicatorDestroyed(), 'third disable must destroy the indicator');
    assert(thirdContainerDestroyed(), 'third disable must destroy the indicator container');
    verifyNoResidualState(third, baselineCount, baselineMenuCount, 'third disable');

    await Scripting.waitLeisure();
}

export function finish() {}
