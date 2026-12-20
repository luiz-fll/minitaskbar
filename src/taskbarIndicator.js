import GObject from 'gi://GObject';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';

import {Taskbar} from './taskbar.js';

/** Panel status-area role used for the taskbar indicator. */
export const TASKBAR_ROLE = 'gnome-minitaskbar';

const FALLBACK_ICON_SIZE = 16;

// The shell theme sizes panel icons at 1.091em relative to the panel font.
const PANEL_ICON_SIZE_RATIO = 1.091;

/**
 * Derive the icon size used by other panel components from the panel font.
 *
 * @returns {number} icon size in logical pixels
 */
function getPanelIconSize() {
    try {
        const container = Main.panel?.statusArea?.activities?.container;
        const fontSize = container?.get_theme_node()?.get_font_size() ?? 0;
        if (fontSize > 0)
            return Math.round(fontSize * PANEL_ICON_SIZE_RATIO);
    } catch (error) {
        // Fall back to the standard panel icon size.
    }

    return FALLBACK_ICON_SIZE;
}

/**
 * Panel element hosting the taskbar.
 *
 * Phase 4 renders one icon button per eligible window in authoritative order.
 * The focus pill and richer interactions are added in later phases.
 */
export class TaskbarIndicator extends PanelMenu.Button {
    static {
        GObject.registerClass(this);
    }

    /**
     * @param {WindowTracker} tracker - active tracker
     * @param {WindowOrder} order - active order
     */
    constructor(tracker, order) {
        super(0.0, _('Window taskbar'), true);

        this.set({
            name: TASKBAR_ROLE,
            // The indicator is only a container; individual window items own
            // the hover highlight.
            track_hover: false,
            can_focus: false,
        });
        this.add_style_class_name('gnome-minitaskbar');

        this._taskbarBox = new St.BoxLayout({
            name: 'gnome-minitaskbar-box',
            style_class: 'gnome-minitaskbar-box',
        });
        this.add_child(this._taskbarBox);

        this._taskbar = new Taskbar(tracker, order, {
            iconSize: getPanelIconSize(),
        });
        this._taskbarBox.add_child(this._taskbar);
    }

    /** @returns {Taskbar | null} the hosted taskbar */
    get taskbar() {
        return this._taskbar ?? null;
    }

    /**
     * Destroy the hosted taskbar before the panel button tears down its
     * container and menu.
     *
     * @private
     */
    _onDestroy() {
        if (this._taskbar) {
            this._taskbar.destroy();
            this._taskbar = null;
        }

        super._onDestroy();
    }
}
