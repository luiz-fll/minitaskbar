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
const ICON_TITLE_SPACING = 6;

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
                'drag-begin': {},
                'drag-update': {param_types: [GObject.TYPE_DOUBLE]},
                'drag-end': {},
                'drag-cancel': {},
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
            y_expand: true,
            y_align: Clutter.ActorAlign.FILL,
            accessible_name: entry.title,
            name: `gnome-minitaskbar-window-${entry.id}`,
        });

        this._entry = entry;
        this._iconSize = iconSize;
        this._iconActor = null;
        this._tooltip = null;
        this._dragging = false;
        this._suppressClick = false;

        this._contentBox = new St.BoxLayout({
            y_align: Clutter.ActorAlign.CENTER,
        });
        this.add_child(this._contentBox);

        this._contentSpacer = new St.Widget({width: ICON_TITLE_SPACING});
        this._contentBox.add_child(this._contentSpacer);

        this._marquee = new MarqueeLabel({
            width: Math.round(iconSize * TITLE_WIDTH_IN_ICONS),
            height: iconSize + 2,
            gap: Math.round(iconSize * MARQUEE_GAP_IN_ICONS),
            speed: MARQUEE_SPEED_PX_PER_SECOND,
            fadeWidth: FADE_WIDTH,
        });
        this._contentBox.add_child(this._marquee);

        this._syncIcon();
        this._syncTitle();
        this._syncFocused();

        this.connect('notify::hover', () => this._onHoverChanged());
        this.connect('clicked', () => this._onClicked());
        this.connect('button-press-event', (_actor, event) =>
            this._onButtonPress(event));

        // The pan gesture provides drag thresholding and keeps receiving
        // motion after the pointer leaves the button. Reordering itself is
        // committed to WindowOrder by the owning Taskbar.
        this._dragGesture = new Clutter.PanGesture();
        this._dragGesture.set_begin_threshold(8);
        this._dragGesture.set_required_button(1);
        this._dragGesture.connect('recognize', () =>
            this._onDragRecognized());
        this._dragGesture.connect('pan-update', () =>
            this._onDragUpdate());
        this._dragGesture.connect('end', () => this._onDragEnded());
        this._dragGesture.connect('cancel', () => this._onDragCancelled());
        this.add_action(this._dragGesture);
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

    /**
     * Width of the focused pill computed from its fixed composition.
     *
     * Preferred-width caches can still hold the compact width for a button
     * that was hidden until the focus event, so layout decisions must not rely
     * on them alone.
     *
     * @returns {number} expanded width in logical pixels
     */
    get expandedWidth() {
        try {
            const node = this.get_theme_node();
            const padding = node.get_horizontal_padding();
            const border = node.get_border_width(St.Side.LEFT) +
                node.get_border_width(St.Side.RIGHT);
            return this._iconSize + ICON_TITLE_SPACING +
                this._marquee.viewportWidth + padding + border;
        } catch (error) {
            return 0;
        }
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
        // Reuse GNOME Shell's own dash/window-caption tooltip styling and
        // chrome layer instead of inventing a lookalike.
        this._tooltip = new St.Label({
            style_class: 'dash-label',
            reactive: false,
            can_focus: false,
            text: title,
        });
        Main.layoutManager.addChrome(this._tooltip);
        this._positionTooltip();
        this._tooltip.show();
    }

    /** Hide and destroy the tooltip. */
    hideTooltip() {
        if (!this._tooltip)
            return;

        Main.layoutManager.removeChrome(this._tooltip);
        this._tooltip.destroy();
        this._tooltip = null;
    }

    destroy() {
        if (this._dragging) {
            this._dragging = false;
            this.emit('drag-cancel');
        }
        if (this._tooltip) {
            Main.layoutManager.removeChrome(this._tooltip);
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
        if (this._suppressClick) {
            // A drag just ended; do not also activate or minimize.
            this._suppressClick = false;
            return;
        }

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
        const mouseButton = event.get_button();

        if (mouseButton === 1) {
            // A new press starts a fresh click sequence.
            this._suppressClick = false;
            return Clutter.EVENT_PROPAGATE;
        }

        if (mouseButton !== 3)
            return Clutter.EVENT_PROPAGATE;

        this.hideTooltip();
        this.emit('context-menu-requested');
        return Clutter.EVENT_STOP;
    }

    _onDragRecognized() {
        this._dragging = true;
        this._suppressClick = true;
        this.hideTooltip();
        this.emit('drag-begin');
    }

    _onDragUpdate() {
        if (!this._dragging)
            return;

        const {x} = this._dragGesture.get_centroid_abs();
        this.emit('drag-update', x);
    }

    _onDragEnded() {
        if (!this._dragging)
            return;

        this._dragging = false;
        this.emit('drag-end');
    }

    _onDragCancelled() {
        if (!this._dragging)
            return;

        this._dragging = false;
        this.emit('drag-cancel');
    }

    _positionTooltip() {
        if (!this._tooltip)
            return;

        const [buttonX] = this.get_transformed_position();
        const [buttonWidth] = this.get_transformed_size();
        // St.Label's minimum width only covers padding/border; the natural
        // width is the full single-line title. Positioning and monitor
        // clamping must use the natural width or long titles overflow.
        const [, tooltipWidth] = this._tooltip.get_preferred_width(-1);

        let x = buttonX + (buttonWidth - tooltipWidth) / 2;
        let y = 0;
        const monitor = Main.layoutManager.primaryMonitor;
        try {
            const [, panelY] = Main.panel.get_transformed_position();
            const [, panelHeight] = Main.panel.get_transformed_size();
            const themeNode = this._tooltip.get_theme_node();
            const yOffset = Math.max(TOOLTIP_GAP,
                themeNode.get_length('-y-offset'));
            y = panelY + panelHeight + yOffset;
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
        this._contentSpacer.visible = focused;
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
        actor.y_align = Clutter.ActorAlign.CENTER;
        this._iconActor = actor;
        this._contentBox.insert_child_at_index(actor, 0);

        if (previous)
            previous.destroy();
    }
}
