import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {OverflowMenu} from './overflowMenu.js';
import {WindowButton} from './windowButton.js';
import {WindowContextMenu} from './windowContextMenu.js';

/**
 * Taskbar container rendering one WindowButton per entry in the authoritative
 * WindowOrder, plus an overflow button for items that do not fit.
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
        });

        this._tracker = null;
        this._order = null;
        this._trackerSignalIds = [];
        this._orderSignalIds = [];
        this._panelSignalRecords = [];
        this._buttonsById = new Map();
        this._newWindowIds = new Set();
        this._contextMenu = null;
        this._dragState = null;
        this._overflowButton = null;
        this._overflowMenu = null;
        this._layoutSourceId = 0;
        this._availableWidth = -1;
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
                'window-moved', () => this._onOrderChanged()));
            this._orderSignalIds.push(order.connect(
                'left-expansion-applied', () => this._onOrderChanged()));

            this._trackerSignalIds.push(tracker.connect(
                'window-changed', (_tracker, entry, property) =>
                    this._onWindowChanged(entry, property)));

            this._active = true;

            for (const entry of order.entries)
                this._addButton(entry);

            this._connectPanelGeometrySignals();
            this._queueLayoutUpdate();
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

    /** @returns {number | null} id of the window currently being dragged */
    get draggingId() {
        return this._dragState?.id ?? null;
    }

    /** @returns {number} last measured available width, or -1 */
    get availableWidth() {
        return this._availableWidth;
    }

    /**
     * @returns {St.Button | null} overflow button while it is shown
     */
    get overflowButton() {
        return this._overflowButton?.get_parent() === this
            ? this._overflowButton
            : null;
    }

    /** @returns {OverflowMenu | null} overflow menu */
    get overflowMenu() {
        return this._overflowMenu;
    }

    /** @returns {import('./windowTracker.js').WindowEntry[]} hidden entries */
    get overflowEntries() {
        if (!this._order)
            return [];

        return this._order.entries.filter(entry =>
            this._buttonsById.get(entry.id)?.visible === false);
    }

    destroy() {
        if (this._destroyed)
            return;

        this._destroyed = true;
        this._active = false;

        if (this._layoutSourceId) {
            GLib.source_remove(this._layoutSourceId);
            this._layoutSourceId = 0;
        }

        for (const {owner, id} of this._panelSignalRecords) {
            try {
                owner.disconnect(id);
            } catch (error) {
                // Ignore an already-disconnected owner.
            }
        }
        this._panelSignalRecords = [];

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

        this._cancelDrag({revert: false});
        this._destroyContextMenu();

        if (this._overflowMenu) {
            this._overflowMenu.destroy();
            this._overflowMenu = null;
        }
        if (this._overflowButton) {
            this._overflowButton.destroy();
            this._overflowButton = null;
        }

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
        button.connect('drag-begin', () => this._onDragBegin(button));
        button.connect('drag-update', (_button, stageX) =>
            this._onDragUpdate(button, stageX));
        button.connect('drag-end', () => this._onDragEnd(button));
        button.connect('drag-cancel', () => this._onDragCancel(button));
        this._buttonsById.set(entry.id, button);
        this.add_child(button);
    }

    _onWindowAdded(entry) {
        if (!this.active || !entry)
            return;

        this._newWindowIds.add(entry.id);
        this._addButton(entry);
        this._syncChildOrder();
        this._queueLayoutUpdate();
    }

    _onWindowRemoved(entry) {
        if (!this.active || !entry)
            return;

        this._newWindowIds.delete(entry.id);

        const button = this._buttonsById.get(entry.id);
        if (!button)
            return;

        if (this._dragState?.button === button)
            this._cancelDrag({revert: false});

        if (this._contextMenu?.sourceButton === button)
            this._destroyContextMenu();

        this._buttonsById.delete(entry.id);
        button.destroy();
        this._syncChildOrder();
        this._queueLayoutUpdate();
    }

    _onOrderChanged() {
        this._syncChildOrder();
        this._queueLayoutUpdate();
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
        this._overflowMenu?.updateEntry(entry, property);

        if (property === 'focused' && entry.focused) {
            // A window opened while the taskbar is overflowed takes the first
            // position once it receives focus, so it is immediately visible
            // instead of being buried in the overflow suffix.
            if (this._newWindowIds.has(entry.id)) {
                this._newWindowIds.delete(entry.id);
                if (this._overflowButton?.get_parent() === this) {
                    try {
                        this._order.moveToFront(entry.id);
                    } catch (error) {
                        // The window may already be gone.
                    }
                }
            }

            // Focus controls whether the title viewport is shown, which
            // changes the item's width and therefore the distribution.
            this._queueLayoutUpdate();
        }
    }

    _onDragBegin(button) {
        if (!this.active || !button)
            return;

        if (this._dragState)
            this._cancelDrag();

        const id = button.entryId;
        const originalIndex = this._order.indexOf(id);
        if (originalIndex < 0)
            return;

        this._dragState = {button, id, originalIndex};
        button.add_style_class_name('gnome-minitaskbar-dragging');
    }

    _onDragUpdate(button, stageX) {
        const state = this._dragState;
        if (!state || state.button !== button || !Number.isFinite(stageX))
            return;

        const targetIndex = this._getDragTargetIndex(state.id, stageX);
        const currentIndex = this._order.indexOf(state.id);
        if (targetIndex >= 0 && targetIndex !== currentIndex)
            this._order.moveToIndex(state.id, targetIndex);
    }

    _onDragEnd(button) {
        if (this._dragState?.button !== button)
            return;

        this._clearDragState();
    }

    _onDragCancel(button) {
        if (this._dragState?.button !== button)
            return;

        this._cancelDrag();
    }

    _cancelDrag({revert = true} = {}) {
        const state = this._dragState;
        if (!state)
            return;

        this._clearDragState();

        if (!revert)
            return;

        const currentIndex = this._order.indexOf(state.id);
        if (state.originalIndex >= 0 && currentIndex >= 0 &&
            currentIndex !== state.originalIndex) {
            this._order.moveToIndex(state.id, state.originalIndex);
        }
    }

    _clearDragState() {
        const state = this._dragState;
        if (!state)
            return;

        this._dragState = null;
        state.button.remove_style_class_name('gnome-minitaskbar-dragging');
    }

    /**
     * Index in the array-without-the-dragged-item where the pointer would
     * insert it. WindowOrder.moveToIndex() has the same remove-then-insert
     * semantics, so the value is used directly.
     *
     * @param {number} draggedId - id being dragged
     * @param {number} stageX - pointer position in stage coordinates
     * @returns {number} target index, or -1 if nothing is rendered
     */
    _getDragTargetIndex(draggedId, stageX) {
        let targetIndex = 0;
        let found = false;

        for (const entry of this._order.entries) {
            if (entry.id === draggedId)
                continue;

            const button = this._buttonsById.get(entry.id);
            if (!button || !button.visible)
                continue;

            found = true;
            const [x] = button.get_transformed_position();
            const [width] = button.get_transformed_size();
            if (stageX < x + width / 2)
                break;
            targetIndex++;
        }

        return found || this._order.length === 1 ? targetIndex : -1;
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

        // The overflow button is always the last child; hidden window items
        // still occupy their index positions.
        if (this._overflowButton?.get_parent() === this)
            this.set_child_above_sibling(this._overflowButton, null);
    }

    _connectPanelGeometrySignals() {
        const connect = (owner, signal) => {
            if (!owner)
                return;

            try {
                this._panelSignalRecords.push({
                    owner,
                    id: owner.connect(signal,
                        () => this._queueLayoutUpdate()),
                });
            } catch (error) {
                // A missing signal only means less responsive relayout.
            }
        };

        connect(Main.panel, 'notify::width');
        connect(this._getLeftBox(), 'notify::width');
        connect(Main.layoutManager, 'monitors-changed');
    }

    _getLeftBox() {
        return Main.panel?.statusArea?.activities?.container?.get_parent() ??
            null;
    }

    _queueLayoutUpdate() {
        if (this._layoutSourceId || !this.active)
            return;

        this._layoutSourceId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._layoutSourceId = 0;
            if (this.active)
                this._updateDistribution();
            return GLib.SOURCE_REMOVE;
        });
    }

    /**
     * Maximum width this taskbar may occupy inside the panel's left box.
     *
     * The panel allocates at most half of the space left after the center
     * section to the left box (see Panel.vfunc_allocate in js/ui/panel.js).
     * Using that cap instead of the current left-box width is essential:
     * once the box is narrower than the cap, its allocation equals the
     * current content width, and using it would pin every overflow item
     * forever even after windows close.
     *
     * @returns {number} available width in logical pixels, or -1 if unknown
     */
    _getAvailableWidth() {
        const leftBox = this._getLeftBox();
        if (!leftBox)
            return -1;

        const panel = leftBox.get_parent() ?? Main.panel;
        if (!panel)
            return -1;

        const panelWidth = panel.get_width();
        if (panelWidth <= 0)
            return -1;

        let centerWidth = 0;
        for (const child of panel.get_children()) {
            if (child.name === 'panelCenter') {
                centerWidth = child.get_preferred_width(-1)[1];
                break;
            }
        }

        let centerOffset = 0;
        try {
            const monitor = Main.layoutManager.findMonitorForActor(panel);
            if (monitor) {
                const workArea =
                    Main.layoutManager.getWorkAreaForMonitor(monitor.index);
                centerOffset = 2 * (workArea.x - monitor.x) +
                    workArea.width - monitor.width;
            }
        } catch (error) {
            centerOffset = 0;
        }

        const sideWidth = Math.max(0,
            (panelWidth - centerWidth + centerOffset) / 2);
        const leftCap = Math.floor(sideWidth);

        let ownTop = this;
        while (ownTop.get_parent() && ownTop.get_parent() !== leftBox)
            ownTop = ownTop.get_parent();
        if (ownTop.get_parent() !== leftBox)
            return -1;

        let used = 0;
        let visibleSiblings = 0;
        for (const child of leftBox.get_children()) {
            if (child === ownTop || !child.visible)
                continue;
            used += child.get_width();
            visibleSiblings++;
        }

        let spacing = 0;
        try {
            spacing = Math.max(0, leftBox.get_theme_node().get_length('spacing'));
        } catch (error) {
            spacing = 0;
        }
        const totalVisible = visibleSiblings + 1;
        const spacingWidth = spacing * Math.max(0, totalVisible - 1);

        return Math.max(0, leftCap - used - spacingWidth);
    }

    _updateDistribution() {
        if (!this.active || !this._order)
            return;

        const available = this._getAvailableWidth();
        this._availableWidth = available;
        const buttons = this.buttons;

        if (buttons.length === 0 || available <= 0) {
            for (const button of buttons)
                button.show();
            this._hideOverflowButton();
            return;
        }

        const spacing = this._getSpacing();
        const total = this._sumWidths(buttons, spacing);

        if (total <= available) {
            for (const button of buttons)
                button.show();
            this._hideOverflowButton();
            return;
        }

        this._ensureOverflowButton();
        const overflowWidth = this._preferredWidth(this._overflowButton);
        const budget = Math.max(0, available - overflowWidth - spacing);

        let used = 0;
        let visibleCount = 0;
        for (const button of buttons) {
            const width = this._itemWidth(button);
            const needed = used + (visibleCount > 0 ? spacing : 0) + width;
            if (needed > budget)
                break;
            used = needed;
            visibleCount++;
        }

        // Rightward expansion is the default: if the focused pill already
        // fits in the visible prefix, keep the order. Otherwise expand
        // leftward by persistently displacing the preceding items required to
        // make room, preserving their relative order behind the sequence.
        const focusedIndex = buttons.findIndex(button => button.entry.focused);
        if (focusedIndex >= visibleCount && focusedIndex > 0) {
            const focusedWidth = this._itemWidth(buttons[focusedIndex]);

            if (focusedWidth <= budget) {
                let precedingWidth = 0;
                let precedingCount = 0;

                for (let index = 0; index < focusedIndex; index++) {
                    const next = precedingWidth +
                        this._itemWidth(buttons[index]) + spacing;
                    if (next + focusedWidth > budget)
                        break;
                    precedingWidth = next;
                    precedingCount++;
                }

                const displaceCount = focusedIndex - precedingCount;
                if (displaceCount > 0 &&
                    this._order.displaceForLeftExpansion(
                        buttons[focusedIndex].entryId, displaceCount)) {
                    // The order changed; its queued update redistributes.
                    return;
                }
            }
        }

        for (let index = 0; index < buttons.length; index++) {
            if (index < visibleCount)
                buttons[index].show();
            else
                buttons[index].hide();
        }

        this._overflowButton.show();
        this._syncOverflowMenu();
    }

    _ensureOverflowButton() {
        if (!this._overflowButton) {
            this._overflowButton = new St.Button({
                name: 'gnome-minitaskbar-overflow',
                style_class: 'panel-button gnome-minitaskbar-item ' +
                    'gnome-minitaskbar-overflow-button',
                can_focus: false,
                reactive: true,
                track_hover: true,
                y_expand: true,
                y_align: Clutter.ActorAlign.FILL,
                accessible_name: _('More windows'),
            });
            this._overflowButton.set_child(new St.Icon({
                icon_name: 'view-more-symbolic',
                icon_size: this._iconSize,
                y_align: Clutter.ActorAlign.CENTER,
            }));
            this._overflowButton.connect('clicked', () =>
                this._overflowMenu?.toggle());
            this._overflowButton.connect('button-press-event',
                (_actor, event) => {
                    if (event.get_button() !== 3)
                        return Clutter.EVENT_PROPAGATE;
                    this._overflowMenu?.toggle();
                    return Clutter.EVENT_STOP;
                });
        }

        if (this._overflowButton.get_parent() !== this)
            this.add_child(this._overflowButton);

        if (!this._overflowMenu) {
            this._overflowMenu = new OverflowMenu(this._overflowButton, {
                order: this._order,
                iconSize: this._iconSize,
            });
        }

        this.set_child_above_sibling(this._overflowButton, null);
    }

    _hideOverflowButton() {
        this._overflowMenu?.close();
        this._overflowMenu?.sync([]);

        if (this._overflowButton?.get_parent() === this)
            this.remove_child(this._overflowButton);
    }

    _syncOverflowMenu() {
        if (!this._overflowMenu)
            return;

        this._overflowMenu.sync(this.overflowEntries);
    }

    _preferredWidth(actor) {
        try {
            return actor.get_preferred_width(-1)[1];
        } catch (error) {
            return 0;
        }
    }

    /**
     * Width used for distribution decisions.
     *
     * For the focused item the fixed expanded composition is authoritative;
     * Clutter's preferred-width cache may still contain the compact width
     * right after the title viewport becomes visible.
     *
     * @param {import('./windowButton.js').WindowButton} button - item
     * @returns {number} width in logical pixels
     */
    _itemWidth(button) {
        const preferred = this._preferredWidth(button);
        if (!button.entry.focused)
            return preferred;

        try {
            return Math.max(preferred, button.expandedWidth);
        } catch (error) {
            return preferred;
        }
    }

    _sumWidths(buttons, spacing) {
        let total = 0;
        for (let index = 0; index < buttons.length; index++) {
            total += this._itemWidth(buttons[index]);
            if (index > 0)
                total += spacing;
        }
        return total;
    }

    _getSpacing() {
        try {
            return Math.max(0, this.get_theme_node().get_length('spacing'));
        } catch (error) {
            return 0;
        }
    }
}
