import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {ANIMATION, EASING} from './animations.js';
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
     * @param {WindowTracker} tracker - active tracker
     * @param {WindowOrder} order - active order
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
        this._closingButtons = new Set();
        this._animationIds = new Set();
        this._layoutPending = false;
        this._contextMenu = null;
        this._dragState = null;
        // Reasons why hover tooltips are currently suppressed (open popup,
        // active drag). A set keeps overlapping states from re-enabling too
        // early, mirroring the Dash's "no tooltip while its menu is open".
        this._tooltipSuppression = new Set();
        this._overflowButton = null;
        this._overflowMenu = null;
        this._overflowNeeded = false;
        this._overflowGeneration = 0;
        this._layoutSourceId = 0;
        this._availableWidth = -1;
        this._iconSize = iconSize;
        this._active = false;
        this._destroyed = false;

        // Cleanup must also run when the panel (or another parent) destroys
        // this actor through the GObject/Clutter lifecycle, which bypasses a
        // JS destroy() override. Clutter emits `destroy` from dispose().
        this.connect('destroy', () => this._onDestroy());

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
        return this._overflowNeeded ? this._overflowButton : null;
    }

    /** @returns {OverflowMenu | null} overflow menu */
    get overflowMenu() {
        return this._overflowMenu;
    }

    /** @returns {WindowEntry[]} hidden entries */
    get overflowEntries() {
        if (!this._order)
            return [];

        return this._order.entries.filter(entry =>
            this._buttonsById.get(entry.id)?.visible === false);
    }

    /** @returns {number} buttons currently animating their close */
    get closingCount() {
        return this._closingButtons.size;
    }

    /**
     * Release panel/tracker subscriptions, timers, menus, and child items.
     *
     * Runs from the actor's `destroy` signal and is idempotent.
     *
     * @private
     */
    _onDestroy() {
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

        this._animationIds.clear();
        this._layoutPending = false;
        this._cancelDrag({revert: false});
        this._destroyContextMenu();

        for (const button of this._closingButtons) {
            button.remove_all_transitions();
            button.destroy();
        }
        this._closingButtons.clear();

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
    }

    /**
     * Create and wire the taskbar item for one tracked window.
     *
     * @param {WindowEntry} entry - window entry
     * @param {object} [options] - options
     * @param {boolean} [options.animate] - play the open animation
     * @private
     */
    _addButton(entry, {animate = false} = {}) {
        if (this._buttonsById.has(entry.id))
            return;

        const button = new WindowButton(entry, this._iconSize);
        button.setTooltipEnabled(this._tooltipSuppression.size === 0);
        button.connect('context-menu-requested', () =>
            this._showContextMenu(button));
        button.connect('drag-begin', () => this._onDragBegin(button));
        button.connect('drag-update', (_button, stageX) =>
            this._onDragUpdate(button, stageX));
        button.connect('drag-end', () => this._onDragEnd(button));
        button.connect('drag-cancel', () => this._onDragCancel(button));
        button.connect('animation-started', () =>
            this._animationIds.add(button.entryId));
        button.connect('animation-settled', () =>
            this._onAnimationSettled(button.entryId));
        this._buttonsById.set(entry.id, button);
        this.add_child(button);

        if (animate)
            button.animateOpen();
    }

    /**
     * Handle a window entering the eligible set.
     *
     * @param {WindowEntry} entry - added entry
     * @private
     */
    _onWindowAdded(entry) {
        if (!this.active || !entry)
            return;

        const previous = this._captureVisualPositions();
        this._newWindowIds.add(entry.id);
        this._addButton(entry, {animate: true});
        this._syncChildOrder();
        this._animateToLayout(previous);
        this._queueLayoutUpdate();
    }

    /**
     * Handle a window leaving the eligible set.
     *
     * Visible items play a shrink animation as a UI-group overlay; hidden
     * overflow items are destroyed directly.
     *
     * @param {WindowEntry} entry - removed entry
     * @private
     */
    _onWindowRemoved(entry) {
        if (!this.active || !entry)
            return;

        this._newWindowIds.delete(entry.id);
        this._animationIds.delete(entry.id);

        const button = this._buttonsById.get(entry.id);
        if (!button)
            return;

        const previous = this._captureVisualPositions();

        if (this._dragState?.button === button)
            this._cancelDrag({revert: false});

        if (this._contextMenu?.sourceButton === button)
            this._destroyContextMenu();

        this._buttonsById.delete(entry.id);
        if (button.visible)
            this._startClosingAnimation(button);
        else
            button.destroy();
        this._syncChildOrder();
        this._animateToLayout(previous);
        this._queueLayoutUpdate();
    }

    /**
     * React to an authoritative order change (move, displacement, reorder).
     *
     * @private
     */
    _onOrderChanged() {
        const previous = this._captureVisualPositions();
        this._syncChildOrder();
        this._animateToLayout(previous);
        this._queueLayoutUpdate();
    }

    _showContextMenu(button) {
        if (!this.active || !button)
            return;

        this._destroyContextMenu();
        this._contextMenu = new WindowContextMenu(button);
        this._contextMenu.menu?.connect('open-state-changed', (_menu, open) =>
            this._setTooltipSuppressed('context-menu', open));
        this._contextMenu.open();
    }

    _destroyContextMenu() {
        this._setTooltipSuppressed('context-menu', false);

        if (!this._contextMenu)
            return;

        const menu = this._contextMenu;
        this._contextMenu = null;
        menu.destroy();
    }

    /**
     * Forward a tracker property change to the button and overflow item.
     *
     * Focus changes alter the pill width and therefore schedule a new
     * distribution; a newly focused window opened while overflowed is moved
     * to the front of the order.
     *
     * @param {WindowEntry} entry - changed entry
     * @param {string} property - changed property
     * @private
     */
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
                if (this._overflowNeeded) {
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

    /**
     * Detach a visible item into the UI group and animate its close.
     *
     * @param {WindowButton} button - closing item
     * @private
     */
    _startClosingAnimation(button) {
        let x = 0;
        let y = 0;
        let width = button.width;
        let height = button.height;

        try {
            [x, y] = button.get_transformed_position();
            [width, height] = button.get_transformed_size();
        } catch (error) {
            // Use the last known geometry.
        }

        const parent = button.get_parent();
        if (parent)
            parent.remove_child(button);

        if (!Number.isFinite(x))
            x = 0;
        if (!Number.isFinite(y))
            y = 0;
        if (!Number.isFinite(width) || width <= 0)
            width = Math.max(1, this._itemWidth(button));
        if (!Number.isFinite(height) || height <= 0)
            height = Math.max(1, button.get_preferred_height(width)[1]);

        Main.uiGroup.add_child(button);
        button.set_position(Math.round(x), Math.round(y));
        button.set_size(width, height);

        this._closingButtons.add(button);
        button.animateClose(() => {
            this._closingButtons.delete(button);
            button.destroy();
        });
    }

    _onDragBegin(button) {
        if (!this.active || !button)
            return;

        if (this._dragState)
            this._cancelDrag();

        if (this._contextMenu)
            this._destroyContextMenu();

        const id = button.entryId;
        const originalIndex = this._order.indexOf(id);
        if (originalIndex < 0 || !button.visible)
            return;

        let pointerX = 0;
        try {
            [pointerX] = global.get_pointer();
        } catch (error) {
            pointerX = 0;
        }

        let buttonX = 0;
        let buttonWidth = 0;
        try {
            [buttonX] = button.get_transformed_position();
            [buttonWidth] = button.get_transformed_size();
        } catch (error) {
            // Use zero geometry; the first update re-anchors.
        }

        this._dragState = {
            button,
            id,
            originalIndex,
            grabOffset: pointerX - (buttonX + buttonWidth / 2),
            visibleIds: this.buttons
                .filter(item => item.visible)
                .map(item => item.entryId),
        };

        this._setTooltipSuppressed('drag', true);

        button.add_style_class_name('gnome-minitaskbar-dragging');
        button.cursor_type = Clutter.CursorType.GRABBING;
    }

    _onDragUpdate(button, stageX) {
        const state = this._dragState;
        if (!state || state.button !== button || !Number.isFinite(stageX))
            return;

        const targetIndex = this._getDragTargetIndex(
            state.id, stageX, state.visibleIds);
        const currentIndex = this._order.indexOf(state.id);
        if (targetIndex >= 0 && targetIndex !== currentIndex)
            this._order.moveToIndex(state.id, targetIndex);

        this._followPointer(button, stageX);
    }

    _followPointer(button, stageX) {
        const state = this._dragState;
        if (!state)
            return;

        try {
            const [x] = button.get_transformed_position();
            const [width] = button.get_transformed_size();
            const baseCenter = x + width / 2 - button.translation_x;
            const desiredCenter = stageX - state.grabOffset;
            button.translation_x = desiredCenter - baseCenter;
        } catch (error) {
            // Ignore geometry changes during teardown.
        }
    }

    _onDragEnd(button) {
        if (this._dragState?.button !== button)
            return;

        this._clearDragState();
        this._resumeAfterDrag();
    }

    _onDragCancel(button) {
        if (this._dragState?.button !== button)
            return;

        this._cancelDrag();
        this._resumeAfterDrag();
    }

    /**
     * Cancel an active drag.
     *
     * @param {object} [options] - options
     * @param {boolean} [options.revert] - restore the pre-drag order
     * @private
     */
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

        try {
            state.button.cursor_type = Clutter.CursorType.INHERIT;
            state.button.translation_x = 0;
        } catch (error) {
            // The button may already be destroyed.
        }

        this._setTooltipSuppressed('drag', false);
    }

    /**
     * Enable or disable hover tooltips for a reason, without letting one
     * reason re-enable tooltips that another still suppresses.
     *
     * @param {string} reason - 'drag', 'context-menu', or 'overflow-menu'
     * @param {boolean} suppressed - whether this reason currently applies
     * @private
     */
    _setTooltipSuppressed(reason, suppressed) {
        if (suppressed)
            this._tooltipSuppression.add(reason);
        else
            this._tooltipSuppression.delete(reason);

        const enabled = this._tooltipSuppression.size === 0;
        for (const item of this._buttonsById.values())
            item.setTooltipEnabled(enabled);
    }

    _resumeAfterDrag() {
        if (!this._layoutPending)
            return;

        this._layoutPending = false;
        this._queueLayoutUpdate();
    }

    /**
     * Index in the array-without-the-dragged-item where the pointer would
     * insert it. WindowOrder.moveToIndex() has the same remove-then-insert
     * semantics, so the value is used directly.
     *
     * Only items that were visible when the drag started participate, so a
     * drag can never move windows between the taskbar and overflow.
     *
     * @param {number} draggedId - id being dragged
     * @param {number} stageX - pointer position in stage coordinates
     * @param {number[] | null} visibleIds - ids frozen at drag start
     * @returns {number} target index, or -1 if nothing is rendered
     */
    _getDragTargetIndex(draggedId, stageX, visibleIds = null) {
        const allowed = visibleIds ? new Set(visibleIds) : null;
        const rtl = this.get_text_direction() === Clutter.TextDirection.RTL;
        let targetIndex = 0;
        let found = false;

        for (const entry of this._order.entries) {
            if (entry.id === draggedId)
                continue;
            if (allowed && !allowed.has(entry.id))
                continue;

            const button = this._buttonsById.get(entry.id);
            if (!button || !button.visible)
                continue;

            found = true;
            const [x] = button.get_transformed_position();
            const [width] = button.get_transformed_size();
            const midpoint = x + width / 2;
            // Items are packed in logical order, which St.BoxLayout mirrors
            // under RTL. Insert before the first item whose midpoint the
            // pointer has passed in the reading direction.
            if (rtl ? stageX > midpoint : stageX < midpoint)
                break;
            targetIndex++;
        }

        return found || this._order.length === 1 ? targetIndex : -1;
    }

    /**
     * Reorder window actors to match the authoritative sequence.
     *
     * Uses in-place child reordering so an active drag gesture is not
     * cancelled, and keeps the overflow button last.
     *
     * @private
     */
    _syncChildOrder() {
        if (!this._order)
            return;

        const entries = this._order.entries;
        for (let index = 0; index < entries.length; index++) {
            const button = this._buttonsById.get(entries[index].id);
            if (!button || this.get_child_at_index(index) === button)
                continue;

            // Reorder in place instead of remove/insert: the latter can
            // cancel an active pan gesture when the dragged actor is moved.
            this.set_child_at_index(button, index);
        }

        // The overflow button is always the last child; hidden window items
        // still occupy their index positions.
        if (this._overflowButton?.get_parent() === this)
            this.set_child_above_sibling(this._overflowButton, null);
    }

    /**
     * Current on-screen X position of every visible item, used as the FLIP
     * starting point before a layout change.
     *
     * @returns {Map<number, number>} window id to stage X
     */
    _captureVisualPositions() {
        const positions = new Map();

        for (const [id, button] of this._buttonsById) {
            if (!button.visible)
                continue;

            try {
                const [x] = button.get_transformed_position();
                if (Number.isFinite(x))
                    positions.set(id, x);
            } catch (error) {
                // A button without allocation cannot be animated.
            }
        }

        return positions;
    }

    /**
     * Target X position of every visible item according to the current order.
     *
     * @returns {Map<number, number>} window id to stage X
     */
    _computeLayout() {
        const layout = new Map();
        if (!this._order)
            return layout;

        let x = 0;
        try {
            [x] = this.get_transformed_position();
        } catch (error) {
            x = 0;
        }

        const spacing = this._getSpacing();
        for (const entry of this._order.entries) {
            const button = this._buttonsById.get(entry.id);
            if (!button || !button.visible)
                continue;

            layout.set(entry.id, x);
            const width = Number.isFinite(button.width)
                ? button.width
                : this._itemWidth(button);
            x += width + spacing;
        }

        return layout;
    }

    /**
     * Animate every item that moved from its previous visual position to the
     * target position of the new layout.
     *
     * @param {Map<number, number>} previous - positions before the change
     */
    _animateToLayout(previous) {
        if (!this.active)
            return;

        const target = this._computeLayout();

        for (const [id, oldX] of previous) {
            if (id === this._dragState?.id)
                continue;

            const newX = target.get(id);
            const button = this._buttonsById.get(id);
            if (newX === undefined || !button || !button.visible)
                continue;

            const delta = oldX - newX;
            button.remove_transition('translation-x');

            if (!Number.isFinite(delta) || Math.abs(delta) < 1) {
                button.translation_x = 0;
                continue;
            }

            button.translation_x = delta;
            button.ease({
                translation_x: 0,
                duration: ANIMATION.MOVE_MS,
                mode: EASING,
            });
        }
    }

    /**
     * Watch panel/left-box allocation and monitor changes so the item/
     * overflow split is recalculated when available width changes.
     *
     * @private
     */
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
        connect(Main.panel, 'notify::allocation');
        connect(this._getLeftBox(), 'notify::width');
        connect(this._getLeftBox(), 'notify::allocation');
        connect(Main.layoutManager, 'monitors-changed');
    }

    /**
     * @returns {St.Widget | null} the panel's left section container
     * @private
     */
    _getLeftBox() {
        if (!Main.panel)
            return null;

        // Prefer the taskbar's own ancestry: it is the authoritative answer
        // and does not depend on Activities being present in this session
        // mode. During construction the indicator is not inserted yet, so
        // fall back to the Activities button's parent, which is the same box.
        let actor = this;
        while (actor?.get_parent() && actor.get_parent() !== Main.panel)
            actor = actor.get_parent();
        if (actor?.get_parent() === Main.panel)
            return actor;

        return Main.panel.statusArea?.activities?.container?.get_parent() ??
            null;
    }

    /**
     * Coalesce a distribution pass into one idle callback.
     *
     * Deferred while items are animating or being dragged, then resumed when
     * the last animation settles.
     *
     * An idle source already runs before the next redraw, and this pass only
     * flips visibility and starts transitions, so
     * Meta.LaterType.BEFORE_REDRAW would add compositor coupling without
     * preventing an intermediate frame. The source is cancelled on teardown.
     *
     * @private
     */
    _queueLayoutUpdate() {
        if (this._layoutSourceId || !this.active)
            return;

        // Do not redistribute while items are animating or being dragged:
        // doing so mid-animation causes items to jump between the taskbar and
        // overflow and stacks new transitions on top of running ones.
        if (this._animationIds.size > 0 || this._dragState) {
            this._layoutPending = true;
            return;
        }

        this._layoutSourceId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._layoutSourceId = 0;
            if (!this.active)
                return GLib.SOURCE_REMOVE;

            if (this._animationIds.size > 0 || this._dragState) {
                this._layoutPending = true;
                return GLib.SOURCE_REMOVE;
            }

            this._updateDistribution();
            return GLib.SOURCE_REMOVE;
        });
    }

    _onAnimationSettled(id) {
        this._animationIds.delete(id);

        if (this._animationIds.size === 0 && !this._dragState &&
            this._layoutPending) {
            this._layoutPending = false;
            this._queueLayoutUpdate();
        }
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
        // A missing center section (other session modes) allocates no center
        // width, so zero is correct rather than a reason to disable overflow.
        // The cap below still matches Panel.vfunc_allocate.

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

    /**
     * Compute the main/overflow split and reconcile item visibility.
     *
     * Rightward pill expansion is the default. When the focused pill does not
     * fit in the visible prefix, preceding items are persistently displaced
     * through WindowOrder and the resulting order change triggers another
     * pass.
     *
     * @private
     */
    _updateDistribution() {
        if (!this.active || !this._order)
            return;


        const previous = this._captureVisualPositions();
        const available = this._getAvailableWidth();
        this._availableWidth = available;
        const buttons = this.buttons;

        if (buttons.length === 0 || available <= 0) {
            for (const button of buttons)
                this._setItemVisible(button, true);
            this._hideOverflowButton();
            this._animateToLayout(previous);
            return;
        }

        const spacing = this._getSpacing();
        const total = this._sumWidths(buttons, spacing);

        if (total <= available) {
            for (const button of buttons)
                this._setItemVisible(button, true);
            this._hideOverflowButton();
            this._animateToLayout(previous);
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

        for (let index = 0; index < buttons.length; index++)
            this._setItemVisible(buttons[index], index < visibleCount);

        this._animateToLayout(previous);
        this._syncOverflowMenu();
    }

    /**
     * Show or hide one item while normalizing interrupted animations.
     *
     * @param {WindowButton} button - item
     * @param {boolean} visible - desired visibility
     * @private
     */
    _setItemVisible(button, visible) {
        if (visible) {
            if (button.visible)
                return;

            button.remove_transition('scale-x');
            button.remove_transition('scale-y');
            button.set({scale_x: 1, scale_y: 1, translation_x: 0});
            button.opacity = 0;
            button.show();
            button.ease({
                opacity: 255,
                duration: ANIMATION.OVERFLOW_MS,
                mode: EASING,
            });
        } else {
            if (!button.visible)
                return;

            // Normalize any interrupted grow/pill animation so a button
            // returning from overflow never keeps a partial scale.
            button.remove_all_transitions();
            button.set({
                opacity: 255,
                scale_x: 1,
                scale_y: 1,
                translation_x: 0,
            });
            button.hide();
        }
    }

    /**
     * Create/parent the overflow button and its menu when overflow is needed.
     *
     * @private
     */
    _ensureOverflowButton() {
        this._overflowNeeded = true;
        this._overflowGeneration++;

        if (!this._overflowButton) {
            this._overflowButton = new St.Button({
                name: 'gnome-minitaskbar-overflow',
                style_class: 'panel-button gnome-minitaskbar-item ' +
                    'gnome-minitaskbar-overflow-button',
                can_focus: true,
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
            this._overflowButton.connect('key-press-event',
                (_actor, event) => {
                    const symbol = event.get_key_symbol();
                    const menuKey = symbol === Clutter.KEY_Menu ||
                        (symbol === Clutter.KEY_F10 &&
                            (event.get_state() &
                                Clutter.ModifierType.SHIFT_MASK) !== 0);
                    if (!menuKey)
                        return Clutter.EVENT_PROPAGATE;
                    this._overflowMenu?.toggle();
                    return Clutter.EVENT_STOP;
                });
        }

        if (this._overflowButton.get_parent() !== this) {
            this.add_child(this._overflowButton);
            this._overflowButton.set_pivot_point(0.5, 0.5);
            this._overflowButton.opacity = 0;
            this._overflowButton.set_scale(0.8, 0.8);
        }

        if (!this._overflowMenu) {
            this._overflowMenu = new OverflowMenu(this._overflowButton, {
                order: this._order,
                iconSize: this._iconSize,
            });
            this._overflowMenu.menu?.connect('open-state-changed',
                (_menu, open) =>
                    this._setTooltipSuppressed('overflow-menu', open));
        }

        this._overflowButton.remove_transition('opacity');
        this._overflowButton.remove_transition('scale-x');
        this._overflowButton.remove_transition('scale-y');
        this._overflowButton.ease({
            opacity: 255,
            scale_x: 1,
            scale_y: 1,
            duration: ANIMATION.OVERFLOW_MS,
            mode: EASING,
        });

        this.set_child_above_sibling(this._overflowButton, null);
    }

    /**
     * Fade the overflow button out and unparent it once nothing overflows.
     *
     * @private
     */
    _hideOverflowButton() {
        const wasNeeded = this._overflowNeeded;
        this._overflowNeeded = false;

        if (wasNeeded) {
            this._overflowMenu?.close();
            this._overflowMenu?.sync([]);
        }

        const button = this._overflowButton;
        if (!button || button.get_parent() !== this)
            return;

        const generation = ++this._overflowGeneration;
        button.remove_transition('opacity');
        button.remove_transition('scale-x');
        button.remove_transition('scale-y');
        button.ease({
            opacity: 0,
            scale_x: 0.8,
            scale_y: 0.8,
            duration: ANIMATION.OVERFLOW_MS,
            mode: EASING,
            onComplete: () => {
                if (generation !== this._overflowGeneration ||
                    this._overflowNeeded) {
                    return;
                }
                if (button.get_parent() === this)
                    this.remove_child(button);
            },
        });
    }

    /**
     * Mirror the currently hidden entries into the overflow menu.
     *
     * @private
     */
    _syncOverflowMenu() {
        if (!this._overflowMenu)
            return;

        this._overflowMenu.sync(this.overflowEntries);
    }

    /**
     * @param {Clutter.Actor} actor - actor to measure
     * @returns {number} natural preferred width
     * @private
     */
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
     * @param {WindowButton} button - item
     * @returns {number} width in logical pixels
     */
    _itemWidth(button) {
        if (button.entry.focused) {
            return Math.max(
                this._preferredWidth(button), button.expandedWidth);
        }

        // Non-focused items always settle back to the compact width. Using
        // that target instead of a mid-retraction allocation keeps the
        // distribution stable while the pill animates.
        return button.compactWidth;
    }

    /**
     * @param {WindowButton[]} buttons - items
     * @param {number} spacing - taskbar spacing
     * @returns {number} total width including spacing
     * @private
     */
    _sumWidths(buttons, spacing) {
        let total = 0;
        for (let index = 0; index < buttons.length; index++) {
            total += this._itemWidth(buttons[index]);
            if (index > 0)
                total += spacing;
        }
        return total;
    }

    /**
     * @returns {number} horizontal spacing between taskbar items
     * @private
     */
    _getSpacing() {
        try {
            return Math.max(0, this.get_theme_node().get_length('spacing'));
        } catch (error) {
            return 0;
        }
    }
}
