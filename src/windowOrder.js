import GLib from 'gi://GLib';

import {EventEmitter} from 'resource:///org/gnome/shell/misc/signals.js';

const ORDER_SETTING_KEY = 'window-order';
const SAVE_DEBOUNCE_MS = 250;

/**
 * Authoritative ordering model for tracked taskbar windows.
 *
 * The order is seeded once from the tracker using Meta.Window's stable
 * creation sequence. After that, it changes only through explicit ordering
 * operations (new eligible windows append, removals shift, overflow activation
 * moves to front, drag-and-drop moves, and leftward pill expansion).
 *
 * A visual taskbar and the overflow menu must both consume this single order
 * rather than maintaining another logical or visual sequence.
 *
 * When a GSettings object is supplied, explicit ordering changes are persisted
 * so the order survives the lock screen, where GNOME Shell disables ordinary
 * extensions and re-enables them after unlocking.
 */
export class WindowOrder extends EventEmitter {
    /**
     * @param {WindowTracker} tracker - active tracker
     * @param {object} [options] - options
     * @param {object} [options.settings] - Gio.Settings with window-order
     */
    constructor(tracker, {settings = null} = {}) {
        super();

        this._tracker = null;
        this._trackerSignalIds = [];
        this._entries = [];
        this._indexById = new Map();
        this._settings = settings;
        this._saveSourceId = 0;
        this._active = false;
        this._destroyed = false;

        try {
            if (!tracker || !tracker.active) {
                throw new Error(
                    'WindowOrder requires an active WindowTracker');
            }

            this._tracker = tracker;

            // Subscribe before seeding so no event emitted while the order is
            // being initialized can be missed. GJS is single-threaded, so no
            // event can interleave between this subscription and the snapshot.
            this._trackerSignalIds.push(tracker.connect(
                'window-added', (_tracker, entry) =>
                    this._onWindowAdded(entry)));
            this._trackerSignalIds.push(tracker.connect(
                'window-removed', (_tracker, entry) =>
                    this._onWindowRemoved(entry)));

            this._active = true;

            const initialEntries = tracker.entries.slice().sort(
                (a, b) => a.stableSequence - b.stableSequence || a.id - b.id);
            for (const entry of initialEntries) {
                if (this._indexById.has(entry.id))
                    continue;
                this._indexById.set(entry.id, this._entries.length);
                this._entries.push(entry);
            }

            this._restoreOrder();
        } catch (error) {
            this.destroy();
            throw error;
        }
    }

    get active() {
        return this._active && !this._destroyed;
    }

    /**
     * Snapshot of the authoritative order.
     *
     * Consumers must treat the array as read-only and perform mutations only
     * through the methods below.
     *
     * @returns {WindowEntry[]} ordered entries
     */
    get entries() {
        return this._entries.slice();
    }

    get length() {
        return this._entries.length;
    }

    /**
     * @param {number} id - Meta.Window.get_id() value
     * @returns {number} current position, or -1 when not present
     */
    indexOf(id) {
        return this._indexById.get(id) ?? -1;
    }

    /**
     * @param {number} id - Meta.Window.get_id() value
     * @returns {WindowEntry | null} entry at id
     */
    getEntryById(id) {
        const index = this._indexById.get(id);
        return index === undefined ? null : this._entries[index] ?? null;
    }

    /**
     * Move a window to the first position, used when an overflow window is
     * activated.
     *
     * @param {number} id - Meta.Window.get_id() value
     * @returns {boolean} whether the order changed
     */
    moveToFront(id) {
        return this.moveToIndex(id, 0);
    }

    /**
     * Move a window to an explicit position, used for drag-and-drop ordering.
     *
     * @param {number} id - Meta.Window.get_id() value
     * @param {number} targetIndex - final zero-based position
     * @returns {boolean} whether the order changed
     */
    moveToIndex(id, targetIndex) {
        if (!this.active)
            return false;

        const oldIndex = this._indexById.get(id);
        if (oldIndex === undefined)
            return false;

        if (!Number.isInteger(targetIndex) ||
            targetIndex < 0 || targetIndex >= this._entries.length) {
            return false;
        }

        if (targetIndex === oldIndex)
            return false;

        const [entry] = this._entries.splice(oldIndex, 1);
        this._entries.splice(targetIndex, 0, entry);
        this._rebuildIndex();

        this._scheduleOrderSave();
        this.emit('window-moved', entry, oldIndex, targetIndex);
        return true;
    }

    /**
     * Apply the persistent ordering operation required when the focused pill
     * expands to the left.
     *
     * The focused entry moves ahead of up to `precedingCount` entries directly
     * before it. Those displaced entries are moved behind the remaining suffix
     * while preserving their original relative order.
     *
     * For `A B C D`, focusing `C` with one displaced item produces
     * `A C D B`; with two displaced items it produces `C D A B`.
     *
     * @param {number} focusedId - Meta.Window.get_id() of the focused entry
     * @param {number} precedingCount - number of preceding entries displaced
     * @returns {boolean} whether the order changed
     */
    displaceForLeftExpansion(focusedId, precedingCount) {
        if (!this.active)
            return false;

        const oldIndex = this._indexById.get(focusedId);
        if (oldIndex === undefined)
            return false;

        if (!Number.isFinite(precedingCount))
            return false;

        const count = Math.max(0, Math.min(
            oldIndex, Math.floor(precedingCount)));
        if (count === 0)
            return false;

        const entry = this._entries[oldIndex];
        const displaced = this._entries.slice(
            oldIndex - count, oldIndex);
        const prefix = this._entries.slice(0, oldIndex - count);
        const suffix = this._entries.slice(oldIndex + 1);
        const newIndex = prefix.length;

        this._entries = [...prefix, entry, ...suffix, ...displaced];
        this._rebuildIndex();
        this._scheduleOrderSave();

        this.emit(
            'left-expansion-applied',
            entry,
            oldIndex,
            newIndex,
            displaced.slice());
        return true;
    }

    /**
     * Apply a persisted order to the seeded entries.
     *
     * Unknown and duplicate ids are ignored; entries that are not persisted
     * keep their deterministic stable-sequence order after the restored ones.
     * A settings read failure leaves the natural order untouched.
     *
     * @private
     */
    _restoreOrder() {
        if (!this._settings)
            return;

        let saved;
        try {
            saved = this._settings.get_strv(ORDER_SETTING_KEY);
        } catch (error) {
            logError(error, 'Failed to read the taskbar window order');
            return;
        }

        if (saved.length === 0)
            return;

        const byId = new Map(this._entries.map(entry => [entry.id, entry]));
        const restored = [];
        const restoredIds = new Set();

        for (const value of saved) {
            const id = Number.parseInt(value, 10);
            if (!Number.isInteger(id) || restoredIds.has(id))
                continue;
            restoredIds.add(id);
            const entry = byId.get(id);
            if (entry)
                restored.push(entry);
        }

        if (restored.length === 0)
            return;

        for (const entry of this._entries) {
            if (!restoredIds.has(entry.id))
                restored.push(entry);
        }

        this._entries = restored;
        this._rebuildIndex();
    }

    /**
     * Coalesce rapid ordering changes (drag updates) into one settings write.
     *
     * @private
     */
    _scheduleOrderSave() {
        if (!this._settings || this._saveSourceId || this._destroyed)
            return;

        this._saveSourceId = GLib.timeout_add_once(
            GLib.PRIORITY_DEFAULT, SAVE_DEBOUNCE_MS, () => {
                this._saveSourceId = 0;
                this._saveOrder();
                return GLib.SOURCE_REMOVE;
            });
    }

    /**
     * Persist the current order, ignoring settings failures.
     *
     * @private
     */
    _saveOrder() {
        if (!this._settings)
            return;

        try {
            this._settings.set_strv(ORDER_SETTING_KEY,
                this._entries.map(entry => String(entry.id)));
        } catch (error) {
            logError(error, 'Failed to persist the taskbar window order');
        }
    }

    /**
     * Write a pending order change immediately (extension disable/lock).
     *
     * @private
     */
    _flushOrderSave() {
        if (!this._saveSourceId)
            return;

        try {
            GLib.source_remove(this._saveSourceId);
        } catch (error) {
            // The timeout may already have fired.
        }
        this._saveSourceId = 0;
        this._saveOrder();
    }

    destroy() {
        if (this._destroyed)
            return;

        this._flushOrderSave();
        this._destroyed = true;
        this._active = false;
        this._settings = null;

        if (this._tracker) {
            for (const signalId of this._trackerSignalIds) {
                try {
                    this._tracker.disconnect(signalId);
                } catch (error) {
                    // Ignore an already-disconnected or destroyed tracker.
                }
            }
        }
        this._trackerSignalIds = [];
        this._tracker = null;

        this._entries = [];
        this._indexById.clear();
        this.disconnectAll();
    }

    /** @private */
    _onWindowAdded(entry) {
        if (!this.active || !entry)
            return;

        if (this._indexById.has(entry.id))
            return;

        this._indexById.set(entry.id, this._entries.length);
        this._entries.push(entry);
        this.emit('window-added', entry, this._entries.length - 1);
    }

    /** @private */
    _onWindowRemoved(entry) {
        if (!this.active || !entry)
            return;

        const index = this._indexById.get(entry.id);
        if (index === undefined)
            return;

        const [removed] = this._entries.splice(index, 1);
        this._rebuildIndex();
        this.emit('window-removed', removed, index);
    }

    /**
     * Rebuild the id-to-index lookup after a structural change.
     *
     * @private
     */
    _rebuildIndex() {
        this._indexById.clear();
        for (let index = 0; index < this._entries.length; index++)
            this._indexById.set(this._entries[index].id, index);
    }
}
