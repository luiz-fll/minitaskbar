import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Scripting from 'resource:///org/gnome/shell/ui/scripting.js';

export const METRICS = {};

export function init() {}

export async function run() {
    if (!Main.panel)
        throw new Error('GNOME Shell top panel is unavailable');

    if (!global.display)
        throw new Error('Meta.Display is unavailable');

    const monitor = Main.layoutManager.primaryMonitor;
    if (!monitor || monitor.width <= 0 || monitor.height <= 0)
        throw new Error('No usable primary monitor in the isolated shell');

    await Scripting.waitLeisure();
}

export function finish() {}
