import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {ANIMATION, EASING, EASING_IN} from './animations.js';
import {MarqueeLabel} from './marqueeLabel.js';

// Title viewport expressed in icon widths. The pill's total width therefore
// stays fixed and independent of the title length.
const TITLE_WIDTH_IN_ICONS = 4;
const MARQUEE_GAP_IN_ICONS = 1.5;
const MARQUEE_SPEED_PX_PER_SECOND = 30;
const FADE_WIDTH = 10;
const TOOLTIP_GAP = 6;
const ICON_TITLE_SPACING = 6;
const TOOLTIP_DELAY_MS = 300;

/**
 * One taskbar item representing a single eligible window.
 *
 * The focused item becomes a pill containing the application icon and a
 * fixed-width title viewport; inactive items show only the icon. The title
 * scrolls continuously while focused and long, and a full-title tooltip is
 * shown below the panel on hover.
 *
 * Items are keyboard focusable: Space/Return activate them (via St.Button)
 * and the Menu key or Shift+F10 opens the context menu.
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
                'animation-started': {},
                'animation-settled': {},
            },
        }, this);
    }

    /**
     * @param {WindowEntry} entry - window entry
     * @param {number} iconSize - icon size in logical pixels
     */
    constructor(entry, iconSize) {
        super({
            style_class: 'panel-button gnome-minitaskbar-item',
            // Panel items participate in keyboard navigation; St.Button
            // handles Space/Return activation once focusable.
            can_focus: true,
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
        this._tooltipEnabled = true;
        this._tooltipTimeoutId = 0;
        this._dragging = false;
        this._suppressClick = false;
        this._pillGeneration = 0;
        this._animationTokens = new Set();
        this._nextAnimationToken = 1;
        this._destroyed = false;

        // A persistent tooltip follows the Dash pattern: create it once,
        // hide/show it, and destroy it with the button. Recreating it per
        // hover leaves unallocated actors behind and needs a delayed destroy
        // workaround. It lives in the chrome layer, not among our children.
        this._tooltip = new St.Label({
            style_class: 'dash-label',
            reactive: false,
            can_focus: false,
            text: '',
        });
        this._tooltip.hide();
        Main.layoutManager.addChrome(this._tooltip);

        // Cleanup must also run when a parent destroys this actor through the
        // GObject/Clutter lifecycle, which does not call the JS destroy()
        // method. The signal is emitted from Clutter.Actor.dispose().
        this.connect('destroy', () => this._onDestroy());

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
        this._syncFocused({animate: false});

        this.connect('notify::hover', () => this._onHoverChanged());
        this.connect('notify::mapped', () => this._syncTextColor());
        this.connect('style-changed', () => this._syncTextColor());
        this.connect('clicked', () => this._onClicked());
        this.connect('button-press-event', (_actor, event) =>
            this._onButtonPress(event));
        this.connect('key-press-event', (_actor, event) =>
            this._onKeyPress(event));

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

    /** @returns {WindowEntry} the window entry */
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

    /** @returns {Clutter.Actor | null} current icon actor */
    get iconActor() {
        return this._iconActor;
    }

    /** @returns {MarqueeLabel} title viewport */
    get marquee() {
        return this._marquee;
    }

    /**
     * Width of the item with the title viewport collapsed.
     *
     * @returns {number} compact width in logical pixels
     */
    get compactWidth() {
        try {
            const node = this.get_theme_node();
            return this._iconSize + node.get_horizontal_padding() +
                node.get_border_width(St.Side.LEFT) +
                node.get_border_width(St.Side.RIGHT);
        } catch (error) {
            return 0;
        }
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
        return this.compactWidth + ICON_TITLE_SPACING +
            this._marquee.viewportWidth;
    }

    /** @returns {St.Label | null} tooltip actor while the button lives */
    get tooltipActor() {
        return this._tooltip;
    }

    /** @returns {boolean} whether hover may show the tooltip */
    get tooltipEnabled() {
        return this._tooltipEnabled;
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
        if (title === '' || !this._tooltip || this._destroyed)
            return;

        this._tooltip.text = title;
        this._positionTooltip();
        this._tooltip.show();
    }

    /** Hide the tooltip; it is reused by the next hover. */
    hideTooltip() {
        this._tooltip?.hide();
    }

    /**
     * Animate a newly opened window into the taskbar.
     *
     * The icon grows first; if this window is focused, its pill expands only
     * after the icon has appeared.
     */
    animateOpen() {
        this._resetAnimations();
        const token = this._beginAnimation();
        const openGeneration = ++this._pillGeneration;
        this.set_pivot_point(0.5, 0.5);
        this.opacity = 0;
        this.set_scale(0.6, 0.6);

        if (this._marquee.visible) {
            this._marquee.remove_transition('width');
            this._marquee.setScrollingEnabled(false);
            this._marquee.width = 0;
        }

        this.ease({
            opacity: 255,
            scale_x: 1,
            scale_y: 1,
            duration: ANIMATION.OPEN_MS,
            mode: EASING,
            onComplete: () => {
                if (!this._destroyed &&
                    openGeneration === this._pillGeneration &&
                    this._entry.focused) {
                    const generation = ++this._pillGeneration;
                    this._animatePill(true, generation, true, {reset: false});
                }
                this._endAnimation(token);
            },
        });
    }

    /**
     * Animate a closing window: retract the pill, then shrink the icon.
     *
     * @param {Function} [onComplete] - called when the shrink finishes
     */
    animateClose(onComplete = null) {
        this._resetAnimations();
        const token = this._beginAnimation();
        const generation = ++this._pillGeneration;
        this._marquee.setScrollingEnabled(false);
        this._marquee.remove_transition('width');
        this.set_pivot_point(0.5, 0.5);

        const shrink = () => {
            this.ease({
                opacity: 0,
                scale_x: 0.5,
                scale_y: 0.5,
                duration: ANIMATION.CLOSE_MS,
                mode: EASING_IN,
                onComplete: () => {
                    this._endAnimation(token);
                    if (!this._destroyed)
                        onComplete?.();
                },
            });
        };

        if (this._marquee.visible && this._marquee.width > 0) {
            this._marquee.ease({
                width: 0,
                duration: ANIMATION.PILL_RETRACT_MS,
                mode: EASING,
                onComplete: () => {
                    if (this._destroyed ||
                        generation !== this._pillGeneration) {
                        return;
                    }
                    this._marquee.hide();
                    shrink();
                },
            });
        } else {
            shrink();
        }
    }

    /**
     * Release transitions, timers, tooltip chrome, and animation state.
     *
     * Runs from the actor's `destroy` signal (covering both an explicit
     * destroy() and C-side parent destruction) and is idempotent.
     *
     * @private
     */
    _onDestroy() {
        if (this._destroyed)
            return;
        this._destroyed = true;

        this.remove_all_transitions();
        this._cancelTooltipTimeout();
        this._animationTokens.clear();

        if (this._dragging) {
            this._dragging = false;
            this.emit('drag-cancel');
        }

        const tooltip = this._tooltip;
        this._tooltip = null;
        if (tooltip) {
            try {
                Main.layoutManager.removeChrome(tooltip);
            } catch (error) {
                // The chrome actor may already be gone.
            }
            tooltip.destroy();
        }

        if (this._marquee) {
            this._marquee.remove_all_transitions();
            this._marquee.destroy();
            this._marquee = null;
        }
    }

    /**
     * React to pointer hover: schedule or dismiss the tooltip.
     *
     * @private
     */
    _onHoverChanged() {
        if (this.hover && this._tooltipEnabled) {
            this._scheduleTooltip();
        } else {
            this._cancelTooltipTimeout();
            this.hideTooltip();
        }
    }

    /**
     * Enable or disable the hover tooltip.
     *
     * Disabled while a taskbar drag is active, so dragging across items does
     * not create and immediately destroy tooltips (which leaves pending
     * allocations on destroyed actors).
     *
     * @param {boolean} enabled - whether hover may show the tooltip
     */
    setTooltipEnabled(enabled) {
        const value = Boolean(enabled);
        if (this._tooltipEnabled === value)
            return;

        this._tooltipEnabled = value;
        if (!value) {
            this._cancelTooltipTimeout();
            this.hideTooltip();
        }
    }

    /**
     * Arm the hover delay before showing the tooltip.
     *
     * @private
     */
    _scheduleTooltip() {
        this._cancelTooltipTimeout();
        this._tooltipTimeoutId = GLib.timeout_add_once(
            GLib.PRIORITY_DEFAULT, TOOLTIP_DELAY_MS, () => {
                this._tooltipTimeoutId = 0;
                if (this.hover && this._tooltipEnabled)
                    this.showTooltip();
            });
    }

    /**
     * Cancel a pending hover-delay timeout, if any.
     *
     * @private
     */
    _cancelTooltipTimeout() {
        if (!this._tooltipTimeoutId)
            return;

        GLib.source_remove(this._tooltipTimeoutId);
        this._tooltipTimeoutId = 0;
    }

    /**
     * Primary click: minimize the focused window, otherwise restore and
     * activate. Calls suppressed after a drag are ignored.
     *
     * @private
     */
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

    /**
     * Route pointer presses: primary resets click suppression, secondary
     * requests the context menu.
     *
     * @param {Clutter.Event} event - button event
     * @returns {boolean} event propagation result
     * @private
     */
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

    /**
     * Open the context menu from the keyboard (Menu key or Shift+F10).
     *
     * Space/Return activation is handled by St.Button itself.
     *
     * @param {Clutter.Event} event - key event
     * @returns {boolean} event propagation result
     * @private
     */
    _onKeyPress(event) {
        let symbol;
        let state;
        try {
            symbol = event.get_key_symbol();
            state = event.get_state();
        } catch (error) {
            return Clutter.EVENT_PROPAGATE;
        }

        const menuKey = symbol === Clutter.KEY_Menu ||
            (symbol === Clutter.KEY_F10 &&
                (state & Clutter.ModifierType.SHIFT_MASK) !== 0);
        if (!menuKey)
            return Clutter.EVENT_PROPAGATE;

        this.hideTooltip();
        this.emit('context-menu-requested');
        return Clutter.EVENT_STOP;
    }

    /**
     * Pan gesture recognized: enter drag mode and notify the taskbar.
     *
     * @private
     */
    _onDragRecognized() {
        this._dragging = true;
        this._suppressClick = true;
        this.hideTooltip();
        this.emit('drag-begin');
    }

    /**
     * Report the pointer's stage X while dragging.
     *
     * @private
     */
    _onDragUpdate() {
        if (!this._dragging)
            return;

        const {x} = this._dragGesture.get_centroid_abs();
        this.emit('drag-update', x);
    }

    /** @private */
    _onDragEnded() {
        if (!this._dragging)
            return;

        this._dragging = false;
        this.emit('drag-end');
    }

    /** @private */
    _onDragCancelled() {
        if (!this._dragging)
            return;

        this._dragging = false;
        this.emit('drag-cancel');
    }

    /**
     * Center the native tooltip on this item, below the panel and clamped to
     * the primary monitor.
     *
     * @private
     */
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

    /**
     * Apply the focused state and animate the title viewport accordingly.
     *
     * @param {object} [options] - options
     * @param {boolean} [options.animate] - animate the width change
     * @private
     */
    _syncFocused({animate = true} = {}) {
        const focused = this._entry.focused;
        const generation = ++this._pillGeneration;

        if (focused) {
            this.add_style_pseudo_class('checked');
            this.add_style_class_name('gnome-minitaskbar-pill');
            this._contentSpacer.show();
            this._marquee.show();
        }

        this._animatePill(animate, generation, focused);
    }

    /**
     * Animate the title viewport between collapsed and expanded.
     *
     * @param {boolean} animate - whether to animate
     * @param {number} generation - pill state generation
     * @param {boolean} focused - target state
     * @param {object} [options] - options
     * @param {boolean} [options.reset] - reset other animations first
     * @private
     */
    _animatePill(animate, generation, focused, {reset = true} = {}) {
        if (reset)
            this._resetAnimations();

        this._marquee.setScrollingEnabled(false);
        this._marquee.remove_transition('width');

        // An item hidden in overflow has no running frame updates; animating it
        // would leave the animation pending forever and block redistribution.
        if (!this.visible)
            animate = false;

        if (!animate) {
            this._marquee.width = focused ? this._marquee.viewportWidth : 0;
            if (focused)
                this._marquee.setScrollingEnabled(true);
            else
                this._finishRetract(generation);
            return;
        }

        const token = this._beginAnimation();
        this._marquee.ease({
            width: focused ? this._marquee.viewportWidth : 0,
            duration: focused
                ? ANIMATION.PILL_EXPAND_MS
                : ANIMATION.PILL_RETRACT_MS,
            mode: EASING,
            onComplete: () => {
                if (!this._destroyed && generation === this._pillGeneration) {
                    if (focused)
                        this._marquee.setScrollingEnabled(true);
                    else
                        this._finishRetract(generation);
                }
                this._endAnimation(token);
            },
        });
    }

    /**
     * Complete a retraction if it is still the current state.
     *
     * @param {number} generation - pill state generation
     * @private
     */
    _finishRetract(generation) {
        if (this._destroyed ||
            generation !== this._pillGeneration || this._entry.focused) {
            return;
        }

        this._marquee.hide();
        this._contentSpacer.hide();
        this.remove_style_pseudo_class('checked');
        this.remove_style_class_name('gnome-minitaskbar-pill');
    }

    /**
     * Track a running animation; the first one notifies the taskbar.
     *
     * Each animation owns a unique token. A completion can only remove its
     * own token, so a stale callback from an animation that was reset can
     * never decrement a newer animation's state.
     *
     * @returns {number} token identifying this animation
     * @private
     */
    _beginAnimation() {
        const token = this._nextAnimationToken++;
        this._animationTokens.add(token);
        if (this._animationTokens.size === 1)
            this.emit('animation-started');
        return token;
    }

    /**
     * Complete one tracked animation; the last one notifies the taskbar.
     *
     * @param {number} token - token returned by _beginAnimation()
     * @private
     */
    _endAnimation(token) {
        if (this._destroyed || !this._animationTokens.delete(token))
            return;

        if (this._animationTokens.size === 0)
            this.emit('animation-settled');
    }

    /**
     * Drop all tracked animations and notify the taskbar immediately.
     *
     * @private
     */
    _resetAnimations() {
        if (this._animationTokens.size === 0)
            return;

        this._animationTokens.clear();
        if (!this._destroyed)
            this.emit('animation-settled');
    }

    /**
     * Refresh the marquee, accessible name, tooltip text, and text color from
     * the current entry title.
     *
     * @private
     */
    _syncTitle() {
        const title = this._entry.title;
        // Window titles may contain newlines; the marquee is single-line.
        this._marquee.setText(title.replace(/[\r\n]+/g, ' '));
        this.accessible_name = title;
        this._syncTextColor();

        if (this._tooltip)
            this._tooltip.text = title;
    }

    /**
     * Push the panel item's text color into the marquee while it is inside the
     * panel. Closing items are reparented out of the panel and keep the last
     * known color.
     *
     * @private
     */
    _syncTextColor() {
        if (!this._marquee || !this._isInPanel())
            return;

        try {
            const color = this.get_theme_node().get_color('color');
            if (color.alpha > 0)
                this._marquee.setTextColor(color);
        } catch (error) {
            // Keep the last known color.
        }
    }

    /**
     * @returns {boolean} whether this item is still inside the panel tree
     * @private
     */
    _isInPanel() {
        if (!Main.panel)
            return false;

        for (let actor = this; actor; actor = actor.get_parent()) {
            if (actor === Main.panel)
                return true;
        }
        return false;
    }

    /**
     * Recreate the icon actor from the current application association.
     *
     * @private
     */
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
