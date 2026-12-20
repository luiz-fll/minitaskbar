import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {TASKBAR_ROLE, TaskbarIndicator} from './src/taskbarIndicator.js';

function getTaskbarPosition() {
    const leftPanelItems = Main.sessionMode.panel?.left ?? [];
    const activitiesIndex = leftPanelItems.indexOf('activities');
    return activitiesIndex >= 0 ? activitiesIndex + 1 : leftPanelItems.length;
}

export default class MiniTaskbarExtension extends Extension {
    enable() {
        if (!Main.panel)
            throw new Error('GNOME Shell top panel is unavailable');

        this._destroyIndicator();

        const indicator = new TaskbarIndicator();
        this._indicator = indicator;

        try {
            Main.panel.addToStatusArea(
                TASKBAR_ROLE, indicator, getTaskbarPosition(), 'left');
        } catch (error) {
            this._destroyIndicator();
            throw error;
        }
    }

    disable() {
        this._destroyIndicator();
    }

    _destroyIndicator() {
        if (!this._indicator)
            return;

        const indicator = this._indicator;
        this._indicator = null;
        indicator.destroy();
    }
}
