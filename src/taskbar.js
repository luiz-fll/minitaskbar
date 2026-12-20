import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {WindowButton} from './windowButton.js';
import {WindowContextMenu} from './windowContextMenu.js';

/**
 * Taskbar container rendering one WindowButton per entry in the authoritative
 * WindowOrder.
 *
 * Initialization subscribes to the tracker and order first, then synchronously
 * seeds from the current order snapshot, so pre-existing windows and later
 * events are both handled without duplicates.
 */
export class Taskbar extends St.BoxLayout {
    static {
        GObject.registerClass(this);
    }

    /**
     * @param {import('./windowTracker.js').WindowTracker} tracker - active tracker
     * @param {import('./windowOrder.js').WindowOrder} order - active order
     * @param {object} [params] - options
     * @param {number} [params.iconSize] - icon size in logical pixels
     */
    constructor(tracker, order, {iconSize = 16} = {}) {
        super({
            name: 'gnome-minitaskbar-items',
            style_class: 'gnome-minitaskbar-items',
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._tracker = null;
        this._order = null;
        this._trackerSignalIds = [];
        this._orderSignalIds = [];
        this._buttonsById = new Map();
        this._contextMenu = null;
        this._iconSize = iconSize;
        this._active = false;
        this._destroyed = false;

        try {
            if (!tracker || !tracker.active) {
                throw new Error('Taskbar requires an active WindowTracker');
            }
            if (!order || !order.active) {
                throw new Error('Taskbar requires an active WindowOrder');
            }

            this._tracker = tracker;
            this._order = order;

            this._orderSignalIds.push(order.connect(
                'window-added', (_order, entry) =>
                    this._onWindowAdded(entry)));
            this._orderSignalIds.push(order.connect(
                'window-removed', (_order, entry) =>
                    this._onWindowRemoved(entry)));
            this._orderSignalIds.push(order.connect(
                'window-moved', () => this._syncChildOrder()));
            this._orderSignalIds.push(order.connect(
                'left-expansion-applied', () => this._syncChildOrder()));

            this._trackerSignalIds.push(tracker.connect(
                'window-changed', (_tracker, entry, property) =>
                    this._onWindowChanged(entry, property)));

            this._active = true;

            for (const entry of order.entries)
                this._addButton(entry);
        } catch (error) {
            this.destroy();
            throw error;
        }
    }

    get active() {
        return this._active && !this._destroyed;
    }

    /** @returns {number} icon size in logical pixels */
    get iconSize() {
        return this._iconSize;
    }

    /** @returns {WindowButton[]} buttons in current actor order */
    get buttons() {
        return this._order
            ? this._order.entries
                .map(entry => this._buttonsById.get(entry.id))
                .filter(button => button !== undefined)
            : [];
    }

    /**
     * @param {number} id - Meta.Window.get_id() value
     * @returns {WindowButton | null} button representing the window
     */
    getButtonById(id) {
        return this._buttonsById.get(id) ?? null;
    }

    /** @returns {WindowContextMenu | null} currently open context menu */
    get contextMenu() {
        return this._contextMenu;
    }

    destroy() {
        if (this._destroyed)
            return;

        this._destroyed = true;
        this._active = false;

        if (this._tracker) {
            for (const signalId of this._trackerSignalIds) {
                try {
                    this._tracker.disconnect(signalId);
                } catch (error) {
                    // Ignore an already-disconnected or destroyed tracker.
                }
            }
        }
        if (this._order) {
            for (const signalId of this._orderSignalIds) {
                try {
                    this._order.disconnect(signalId);
                } catch (error) {
                    // Ignore an already-disconnected or destroyed order.
                }
            }
        }
        this._trackerSignalIds = [];
        this._orderSignalIds = [];
        this._tracker = null;
        this._order = null;

        this._destroyContextMenu();

        for (const button of this._buttonsById.values())
            button.destroy();
        this._buttonsById.clear();

        super.destroy();
    }

    _addButton(entry) {
        if (this._buttonsById.has(entry.id))
            return;

        const button = new WindowButton(entry, this._iconSize);
        button.connect('context-menu-requested', () =>
            this._showContextMenu(button));
        this._buttonsById.set(entry.id, button);
        this.add_child(button);
    }

    _onWindowAdded(entry) {
        if (!this.active || !entry)
            return;

        this._addButton(entry);
        this._syncChildOrder();
    }

    _onWindowRemoved(entry) {
        if (!this.active || !entry)
            return;

        const button = this._buttonsById.get(entry.id);
        if (!button)
            return;

        if (this._contextMenu?.sourceButton === button)
            this._destroyContextMenu();

        this._buttonsById.delete(entry.id);
        button.destroy();
        this._syncChildOrder();
    }

    _showContextMenu(button) {
        if (!this.active || !button)
            return;

        this._destroyContextMenu();
        this._contextMenu = new WindowContextMenu(button);
        this._contextMenu.open();
    }

    _destroyContextMenu() {
        if (!this._contextMenu)
            return;

        const menu = this._contextMenu;
        this._contextMenu = null;
        menu.destroy();
    }

    _onWindowChanged(entry, property) {
        if (!this.active || !entry)
            return;

        this._buttonsById.get(entry.id)?.update(property);
    }

    _syncChildOrder() {
        if (!this._order)
            return;

        const entries = this._order.entries;
        for (let index = 0; index < entries.length; index++) {
            const button = this._buttonsById.get(entries[index].id);
            if (!button || this.get_child_at_index(index) === button)
                continue;

            if (button.get_parent() === this)
                this.remove_child(button);
            this.insert_child_at_index(button, index);
        }
    }
}
