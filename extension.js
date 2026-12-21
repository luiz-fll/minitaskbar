import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {TASKBAR_ROLE, TaskbarIndicator} from './src/taskbarIndicator.js';
import {WindowOrder} from './src/windowOrder.js';
import {WindowTracker} from './src/windowTracker.js';

/**
 * Position of the taskbar in the panel's left section: immediately after the
 * workspace indicator ("activities") when the session mode provides it.
 *
 * @returns {number} insertion index for Main.panel.addToStatusArea()
 */
function getTaskbarPosition() {
    const leftPanelItems = Main.sessionMode.panel?.left ?? [];
    const activitiesIndex = leftPanelItems.indexOf('activities');
    return activitiesIndex >= 0 ? activitiesIndex + 1 : leftPanelItems.length;
}

/**
 * GNOME Shell 51 extension entry point.
 *
 * Owns the lifetime of the tracking, ordering, and rendering tree and
 * registers the taskbar indicator in the panel's left section. Resources are
 * created in dependency order and destroyed in reverse order.
 *
 * @class
 * @extends Extension
 */
class MiniTaskbarExtension extends Extension {
    /**
     * Build the window tracker, authoritative order, and panel indicator.
     *
     * Rolls back every partially created resource if initialization fails.
     */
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

            // GSettings is optional: a missing/broken schema must not prevent
            // the taskbar from working, it only disables order persistence.
            let settings = null;
            try {
                settings = this.getSettings();
            } catch (error) {
                logError(error, 'Taskbar order persistence is unavailable');
            }

            // WindowOrder subscribes to the tracker before seeding its initial
            // order from the tracker snapshot.
            order = new WindowOrder(tracker, {settings});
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

    /** Destroy the indicator, ordering model, and tracker. */
    disable() {
        this._destroyResources();
    }

    /** @returns {WindowTracker | null} active window tracker, if enabled */
    get windowTracker() {
        return this._tracker ?? null;
    }

    /** @returns {WindowOrder | null} authoritative order, if enabled */
    get windowOrder() {
        return this._order ?? null;
    }

    /**
     * Destroy owned resources in reverse dependency order.
     *
     * Idempotent: used both for enable() rollback and for disable().
     *
     * @private
     */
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

export default MiniTaskbarExtension;
