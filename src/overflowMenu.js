import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {MarqueeLabel} from './marqueeLabel.js';

const TITLE_WIDTH_IN_ICONS = 10;
const MARQUEE_GAP_IN_ICONS = 1.5;
const MARQUEE_SPEED_PX_PER_SECOND = 30;
const FADE_WIDTH = 10;
const ICON_SPACING = 6;
const REMOVE_ANIMATION_MS = 180;

/**
 * One window inside the overflow menu.
 *
 * Shows the application icon, a fixed-width scrolling title, and an
 * individual close button. Activation is handled by OverflowMenu so the menu
 * can close itself and move the window to the front of the order.
 */
export class OverflowWindowItem extends PopupMenu.PopupBaseMenuItem {
    static {
        GObject.registerClass(this);
    }

    /**
     * @param {WindowEntry} entry - window entry
     * @param {number} iconSize - icon size in logical pixels
     * @param {object} [callbacks] - callbacks
     * @param {Function} [callbacks.onClose] - close the represented window
     */
    constructor(entry, iconSize, {onClose = null} = {}) {
        super();

        this._entry = entry;
        this._iconSize = iconSize;
        this._onClose = onClose;
        this._closing = false;
        this._iconActor = null;

        this.add_style_class_name('gnome-minitaskbar-overflow-item');

        this._iconBin = new St.Bin({
            style_class: 'gnome-minitaskbar-overflow-icon',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this.add_child(this._iconBin);

        this.add_child(new St.Widget({width: ICON_SPACING}));

        this._marquee = new MarqueeLabel({
            width: Math.round(iconSize * TITLE_WIDTH_IN_ICONS),
            height: iconSize + 2,
            gap: Math.round(iconSize * MARQUEE_GAP_IN_ICONS),
            speed: MARQUEE_SPEED_PX_PER_SECOND,
            fadeWidth: FADE_WIDTH,
        });
        this._marquee.setText(entry.title);
        this.add_child(this._marquee);

        this.add_child(new St.Bin({x_expand: true}));

        this._closeButton = new St.Button({
            style_class: 'gnome-minitaskbar-overflow-close',
            can_focus: false,
            reactive: true,
            track_hover: true,
            accessible_name: _('Close window'),
        });
        this._closeButton.set_child(new St.Icon({
            icon_name: 'window-close-symbolic',
            icon_size: 12,
        }));
        // Mark the item as closing on press, before the parent item's click
        // gesture can recognize the same event on release.
        this._closeButton.connect('button-press-event', () => {
            this._closing = true;
            return Clutter.EVENT_PROPAGATE;
        });
        this._closeButton.connect('clicked', () => {
            this._onClose?.(this._entry);
        });
        this.add_child(this._closeButton);

        this._syncIcon();

        this.connect('button-press-event', (_actor, event) => {
            if (event.get_button() !== 3)
                return Clutter.EVENT_PROPAGATE;

            // Inside the overflow menu, right-click also activates.
            this.activate(event);
            return Clutter.EVENT_STOP;
        });
    }

    /** @returns {WindowEntry} the entry */
    get entry() {
        return this._entry;
    }

    /** @returns {MarqueeLabel} title viewport */
    get marquee() {
        return this._marquee;
    }

    /** @returns {St.Button} individual close button */
    get closeButton() {
        return this._closeButton;
    }

    /** @returns {boolean} whether a close was requested */
    get closing() {
        return this._closing;
    }

    /**
     * Apply a tracker property change.
     *
     * @param {string} property - property from WindowTracker window-changed
     */
    update(property) {
        switch (property) {
        case 'app':
            this._syncIcon();
            break;
        case 'title':
            this._marquee.setText(
                this._entry.title.replace(/[\r\n]+/g, ' '));
            this.accessible_name = this._entry.title;
            break;
        default:
            break;
        }
    }

    /**
     * Stop the row marquee before destroying the menu item.
     */
    destroy() {
        if (this._marquee) {
            this._marquee.destroy();
            this._marquee = null;
        }
        super.destroy();
    }

    /**
     * Recreate the icon from the current application association.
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

        actor.y_align = Clutter.ActorAlign.CENTER;
        this._iconActor = actor;
        this._iconBin.set_child(actor);

        if (previous)
            previous.destroy();
    }
}

/**
 * Overflow menu listing windows that do not fit in the main taskbar.
 *
 * Its contents always mirror the authoritative WindowOrder: the taskbar calls
 * sync() with the currently hidden entries after every ordering or layout
 * change.
 */
export class OverflowMenu {
    /**
     * @param {WindowButton} overflowButton - anchor
     * @param {object} params - dependencies
     * @param {WindowOrder} params.order - authoritative order
     * @param {number} params.iconSize - icon size in logical pixels
     */
    constructor(overflowButton, {order, iconSize}) {
        this._button = overflowButton;
        this._order = order;
        this._iconSize = iconSize;
        this._items = new Map();

        this._menu = new PopupMenu.PopupMenu(overflowButton, 0.5, St.Side.TOP);
        this._menu.actor.add_style_class_name(
            'gnome-minitaskbar-overflow-menu');
        this._menu.actor.hide();
        Main.uiGroup.add_child(this._menu.actor);
        Main.panel.menuManager.addMenu(this._menu);

        this._menu.connect('open-state-changed', (_menu, open) =>
            this._onOpenStateChanged(open));
    }

    /** @returns {PopupMenu.PopupMenu | null} underlying menu */
    get menu() {
        return this._menu;
    }

    /** @returns {boolean} whether the menu is open */
    get isOpen() {
        return this._menu?.isOpen ?? false;
    }

    /** @returns {OverflowWindowItem[]} items in menu order */
    get items() {
        if (!this._menu)
            return [];

        return this._menu.box.get_children()
            .map(child => child._delegate)
            .filter(item => item instanceof OverflowWindowItem);
    }

    /**
     * @param {number} id - Meta.Window.get_id() value
     * @returns {OverflowWindowItem | null} item for the window
     */
    getItemById(id) {
        return this._items.get(id) ?? null;
    }

    /** Open the overflow menu. */
    open() {
        this._menu?.open();
    }

    /** Close the overflow menu. */
    close() {
        this._menu?.close();
    }

    /** Toggle the overflow menu. */
    toggle() {
        this._menu?.toggle();
    }

    /**
     * Reconcile the menu with the current overflow entries.
     *
     * @param {WindowEntry[]} entries - entries
     *   currently hidden from the main taskbar, in authoritative order
     */
    sync(entries) {
        if (!this._menu)
            return;

        const wanted = new Map(entries.map(entry => [entry.id, entry]));

        for (const [id, item] of [...this._items]) {
            if (!wanted.has(id))
                this._removeItem(id, item);
        }

        for (let index = 0; index < entries.length; index++) {
            const entry = entries[index];
            let item = this._items.get(entry.id);

            if (!item) {
                item = new OverflowWindowItem(entry, this._iconSize, {
                    onClose: e => this._closeWindow(e),
                });
                item.connect('activate', () => this._activateItem(item));
                this._menu.addMenuItem(item);
                this._items.set(entry.id, item);
                item.marquee.setScrollingEnabled(this.isOpen);
            }

            this._menu.moveMenuItem(item, index);
        }
    }

    /**
     * Forward a tracker property change to the matching overflow item.
     *
     * @param {WindowEntry} entry - changed entry
     * @param {string} property - changed property
     */
    updateEntry(entry, property) {
        this._items.get(entry.id)?.update(property);
    }

    /** Destroy the menu and all of its items. */
    destroy() {
        if (!this._menu)
            return;

        const menu = this._menu;
        this._menu = null;
        this._items.clear();
        menu.destroy();
    }

    /**
     * Activate an overflow item: restore, focus, close the menu, and move the
     * window to the front of the authoritative order.
     *
     * @param {OverflowWindowItem} item - activated item
     * @private
     */
    _activateItem(item) {
        if (!this._menu || !this._items.has(item.entry.id) || item.closing)
            return;

        const {entry} = item;
        const {window} = entry;

        try {
            if (window.minimized)
                window.unminimize();
            Main.activateWindow(window);
        } catch (error) {
            logError(error, 'Failed to activate overflow window');
        }

        this._menu.close();
        this._order.moveToFront(entry.id);
    }

    /**
     * @param {WindowEntry} entry - window entry
     * @private
     */
    _closeWindow(entry) {
        try {
            entry.window.delete(global.get_current_time());
        } catch (error) {
            logError(error, 'Failed to close overflow window');
        }
    }

    /**
     * Remove one item, collapsing its row when the menu is open.
     *
     * @param {number} id - window id
     * @param {OverflowWindowItem} item - item to remove
     * @private
     */
    _removeItem(id, item) {
        this._items.delete(id);
        item.marquee.setScrollingEnabled(false);

        if (!this.isOpen) {
            item.destroy();
            return;
        }

        // Collapse the row so the remaining entries animate upward.
        item.set_height(item.get_height());
        item.ease({
            height: 0,
            opacity: 0,
            duration: REMOVE_ANIMATION_MS,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => item.destroy(),
        });
    }

    /**
     * Start or stop row marquees with the menu's open state.
     *
     * @param {boolean} open - whether the menu is open
     * @private
     */
    _onOpenStateChanged(open) {
        for (const item of this.items)
            item.marquee.setScrollingEnabled(open);
    }
}
