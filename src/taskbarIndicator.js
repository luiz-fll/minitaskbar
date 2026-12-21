import GObject from 'gi://GObject';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';

import {Taskbar} from './taskbar.js';

/** Panel status-area role used for the taskbar indicator. */
export const TASKBAR_ROLE = 'gnome-minitaskbar';

const FALLBACK_ICON_SIZE = 16;

/**
 * Read the icon size used by the panel's standard status icons.
 *
 * St.ThemeNode resolves generic CSS lengths with lookup_length(); St.Icon
 * itself uses the inherited `icon-size` property the same way. A temporary
 * icon carrying the panel's `system-status-icon` style class is placed inside
 * the panel for one synchronous theme query and destroyed immediately, so no
 * actor is left attached and no CSS selector is duplicated here.
 *
 * @param {St.Widget | null} anchor - actor inside the panel whose theme
 *   context should be used
 * @returns {number} icon size in logical pixels
 */
export function getPanelIconSize(
    anchor = Main.panel?.statusArea?.activities ?? null) {
    try {
        if (!anchor)
            throw new Error('panel activities indicator is unavailable');

        const probe = new St.Icon({
            style_class: 'system-status-icon',
            icon_name: 'view-more-symbolic',
            icon_size: FALLBACK_ICON_SIZE,
        });

        try {
            anchor.add_child(probe);
            const [found, length] =
                probe.get_theme_node().lookup_length('icon-size', false);
            if (found && length > 0) {
                const {scaleFactor} =
                    St.ThemeContext.get_for_stage(global.stage);
                const size = Math.round(length / (scaleFactor || 1));
                if (size > 0)
                    return size;
            }
        } finally {
            probe.destroy();
        }

        throw new Error('the current theme defines no panel icon-size');
    } catch (error) {
        console.warn(
            `Mini Taskbar: could not read the panel icon size, ` +
            `using ${FALLBACK_ICON_SIZE}px: ${error.message}`);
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
