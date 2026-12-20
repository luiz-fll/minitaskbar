import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {MarqueeLabel} from './marqueeLabel.js';

// Title viewport expressed in icon widths. The pill's total width therefore
// stays fixed and independent of the title length.
const TITLE_WIDTH_IN_ICONS = 4;
const MARQUEE_GAP_IN_ICONS = 1.5;
const MARQUEE_SPEED_PX_PER_SECOND = 30;
const FADE_WIDTH = 10;
const TOOLTIP_GAP = 6;

/**
 * One taskbar item representing a single eligible window.
 *
 * The focused item becomes a pill containing the application icon and a
 * fixed-width title viewport; inactive items show only the icon. The title
 * scrolls continuously while focused and long, and a full-title tooltip is
 * shown below the panel on hover.
 */
export class WindowButton extends St.Button {
    static {
        GObject.registerClass({
            Signals: {
                'context-menu-requested': {},
            },
        }, this);
    }

    /**
     * @param {import('./windowTracker.js').WindowEntry} entry - window entry
     * @param {number} iconSize - icon size in logical pixels
     */
    constructor(entry, iconSize) {
        super({
            style_class: 'panel-button gnome-minitaskbar-item',
            can_focus: false,
            reactive: true,
            track_hover: true,
            accessible_name: entry.title,
            name: `gnome-minitaskbar-window-${entry.id}`,
        });

        this._entry = entry;
        this._iconSize = iconSize;
        this._iconActor = null;
        this._tooltip = null;

        this._contentBox = new St.BoxLayout({
            y_align: Clutter.ActorAlign.CENTER,
        });
        this.add_child(this._contentBox);

        this._marquee = new MarqueeLabel({
            width: Math.round(iconSize * TITLE_WIDTH_IN_ICONS),
            height: iconSize + 2,
            gap: Math.round(iconSize * MARQUEE_GAP_IN_ICONS),
            speed: MARQUEE_SPEED_PX_PER_SECOND,
            fadeWidth: FADE_WIDTH,
        });
        this._marquee.setFadeColor(this._getPanelBackgroundColor());
        this._contentBox.add_child(this._marquee);

        this._syncIcon();
        this._syncTitle();
        this._syncFocused();

        this.connect('notify::hover', () => this._onHoverChanged());
        this.connect('clicked', () => this._onClicked());
        this.connect('button-press-event', (_actor, event) =>
            this._onButtonPress(event));
    }

    /** @returns {import('./windowTracker.js').WindowEntry} the window entry */
    get entry() {
        return this._entry;
    }

    /** @returns {number} the tracked Meta window id */
    get entryId() {
        return this._entry.id;
    }

    /** @returns {number} icon size in logical pixels */
    get iconSize() {
        return this._iconSize;
    }

    /** @returns {import('gi://Clutter').Actor | null} current icon actor */
    get iconActor() {
        return this._iconActor;
    }

    /** @returns {MarqueeLabel} title viewport */
    get marquee() {
        return this._marquee;
    }

    /** @returns {St.Label | null} visible tooltip actor */
    get tooltipActor() {
        return this._tooltip;
    }

    /**
     * Apply a tracker property change for this window.
     *
     * @param {string} property - property from WindowTracker window-changed
     */
    update(property) {
        switch (property) {
        case 'app':
            // Shell.App icon actors stay bound to the app object they were
            // created from, so a changed association or icon needs a new
            // actor.
            this._syncIcon();
            break;
        case 'focused':
            this._syncFocused();
            break;
        case 'title':
            this._syncTitle();
            break;
        default:
            // Workspace, minimization, and maximization do not change the
            // Phase 5 icon/title presentation.
            break;
        }
    }

    /** Show the full-title tooltip below the panel. */
    showTooltip() {
        const title = this._entry.title;
        if (title === '')
            return;

        // Create a fresh actor for every appearance and position it before
        // its first allocation. Repositioning an already allocated actor
        // queues a relayout that may still be pending when it is hidden.
        this.hideTooltip();
        this._tooltip = new St.Label({
            style_class: 'gnome-minitaskbar-tooltip',
            reactive: false,
            can_focus: false,
            text: title,
        });
        Main.uiGroup.add_child(this._tooltip);
        this._positionTooltip();
        this._tooltip.show();
    }

    /** Hide and destroy the tooltip. */
    hideTooltip() {
        if (!this._tooltip)
            return;

        this._tooltip.destroy();
        this._tooltip = null;
    }

    destroy() {
        if (this._tooltip) {
            this._tooltip.destroy();
            this._tooltip = null;
        }
        if (this._marquee) {
            this._marquee.destroy();
            this._marquee = null;
        }
        super.destroy();
    }

    _onHoverChanged() {
        if (this.hover)
            this.showTooltip();
        else
            this.hideTooltip();
    }

    _onClicked() {
        this.hideTooltip();

        try {
            const window = this._entry.window;
            const timestamp = global.get_current_time();

            if (this._entry.focused && !this._entry.minimized) {
                window.minimize();
            } else {
                // Restore minimized windows, then activate. Never change the
                // maximized/unmaximized state here.
                if (this._entry.minimized)
                    window.unminimize();
                Main.activateWindow(window, timestamp);
            }
        } catch (error) {
            logError(error, 'Failed to activate taskbar window');
        }
    }

    _onButtonPress(event) {
        if (event.get_button() !== 3)
            return Clutter.EVENT_PROPAGATE;

        this.hideTooltip();
        this.emit('context-menu-requested');
        return Clutter.EVENT_STOP;
    }

    _getPanelBackgroundColor() {
        try {
            const color = Main.panel.get_theme_node().get_background_color();
            return {
                red: color.red,
                green: color.green,
                blue: color.blue,
            };
        } catch (error) {
            return {red: 0, green: 0, blue: 0};
        }
    }

    _positionTooltip() {
        if (!this._tooltip)
            return;

        const [buttonX] = this.get_transformed_position();
        const [buttonWidth] = this.get_transformed_size();
        const [tooltipWidth] = this._tooltip.get_preferred_width(-1);

        let x = buttonX + (buttonWidth - tooltipWidth) / 2;
        let y = 0;
        const monitor = Main.layoutManager.primaryMonitor;
        try {
            const [, panelY] = Main.panel.get_transformed_position();
            const [, panelHeight] = Main.panel.get_transformed_size();
            y = panelY + panelHeight + TOOLTIP_GAP;
        } catch (error) {
            y = TOOLTIP_GAP;
        }

        if (monitor) {
            x = Math.max(monitor.x + 4,
                Math.min(x, monitor.x + monitor.width - tooltipWidth - 4));
        }

        this._tooltip.set_position(Math.round(x), Math.round(y));
    }

    _syncFocused() {
        const focused = this._entry.focused;

        if (focused) {
            this.add_style_pseudo_class('checked');
            this.add_style_class_name('gnome-minitaskbar-pill');
        } else {
            this.remove_style_pseudo_class('checked');
            this.remove_style_class_name('gnome-minitaskbar-pill');
        }

        this._marquee.visible = focused;
        this._marquee.setScrollingEnabled(focused);
    }

    _syncTitle() {
        const title = this._entry.title;
        // Window titles may contain newlines; the marquee is single-line.
        this._marquee.setText(title.replace(/[\r\n]+/g, ' '));
        this.accessible_name = title;

        if (this._tooltip)
            this._tooltip.text = title;
    }

    _syncIcon() {
        const previous = this._iconActor;
        let actor = null;

        try {
            actor = this._entry.createIconTexture(this._iconSize);
        } catch (error) {
            actor = null;
        }

        if (!actor) {
            actor = new St.Icon({
                gicon: this._entry.icon,
                icon_size: this._iconSize,
            });
        }

        actor.add_style_class_name('gnome-minitaskbar-icon');
        this._iconActor = actor;
        this._contentBox.insert_child_at_index(actor, 0);

        if (previous)
            previous.destroy();
    }
}
