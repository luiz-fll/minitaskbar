import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';

export const TASKBAR_ROLE = 'gnome-minitaskbar';

/**
 * Minimal panel element for the taskbar. Phase 1 only establishes the panel
 * integration point; window items and the focus pill are added in later
 * phases.
 */
export class TaskbarIndicator extends PanelMenu.Button {
    static {
        GObject.registerClass(this);
    }

    constructor() {
        super(0.0, _('Window taskbar'), true);

        this.set({
            name: 'gnome-minitaskbar',
        });
        this.add_style_class_name('gnome-minitaskbar');

        this._taskbarBox = new St.BoxLayout({
            name: 'gnome-minitaskbar-box',
            style_class: 'gnome-minitaskbar-box',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this.add_child(this._taskbarBox);
    }
}
