import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {TASKBAR_ROLE, TaskbarIndicator} from './src/taskbarIndicator.js';
import {WindowOrder} from './src/windowOrder.js';
import {WindowTracker} from './src/windowTracker.js';

function getTaskbarPosition() {
    const leftPanelItems = Main.sessionMode.panel?.left ?? [];
    const activitiesIndex = leftPanelItems.indexOf('activities');
    return activitiesIndex >= 0 ? activitiesIndex + 1 : leftPanelItems.length;
}

export default class MiniTaskbarExtension extends Extension {
    enable() {
        if (!Main.panel)
            throw new Error('GNOME Shell top panel is unavailable');

        this._destroyResources();

        let tracker = null;
        let order = null;
        let indicator = null;

        try {
            tracker = new WindowTracker();
            this._tracker = tracker;

            // WindowOrder subscribes to the tracker before seeding its initial
            // order from the tracker snapshot.
            order = new WindowOrder(tracker);
            this._order = order;

            indicator = new TaskbarIndicator(tracker, order);
            this._indicator = indicator;

            Main.panel.addToStatusArea(
                TASKBAR_ROLE, indicator, getTaskbarPosition(), 'left');
        } catch (error) {
            this._destroyResources();
            throw error;
        }
    }

    disable() {
        this._destroyResources();
    }

    /** @returns {WindowTracker | null} */
    get windowTracker() {
        return this._tracker ?? null;
    }

    /** @returns {WindowOrder | null} */
    get windowOrder() {
        return this._order ?? null;
    }

    _destroyResources() {
        if (this._indicator) {
            const indicator = this._indicator;
            this._indicator = null;
            indicator.destroy();
        }

        if (this._order) {
            const order = this._order;
            this._order = null;
            order.destroy();
        }

        if (this._tracker) {
            const tracker = this._tracker;
            this._tracker = null;
            tracker.destroy();
        }
    }
}
