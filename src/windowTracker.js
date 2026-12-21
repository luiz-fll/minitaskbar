import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {EventEmitter} from 'resource:///org/gnome/shell/misc/signals.js';

const FALLBACK_ICON = Gio.ThemedIcon.new('application-x-executable');

function readAppId(app) {
    try {
        return app?.get_id() ?? null;
    } catch (error) {
        return null;
    }
}

function readAppName(app) {
    try {
        return app?.get_name() ?? null;
    } catch (error) {
        return null;
    }
}

function readAppIcon(app) {
    try {
        return app?.get_icon() ?? null;
    } catch (error) {
        return null;
    }
}

function iconsEqual(first, second) {
    if (first === second)
        return true;
    if (!first || !second)
        return false;

    try {
        if (typeof first.equal === 'function')
            return Boolean(first.equal(second));
    } catch (error) {
        // Fall back to treating distinct icon objects as changed.
    }
    return false;
}

const DIALOG_WINDOW_TYPES = new Set([
    Meta.WindowType.DIALOG,
    Meta.WindowType.MODAL_DIALOG,
]);

const ELIGIBLE_WINDOW_TYPES = new Set([
    Meta.WindowType.NORMAL,
    Meta.WindowType.DIALOG,
    Meta.WindowType.MODAL_DIALOG,
]);

/**
 * Decide whether a Mutter window should be represented by the taskbar.
 *
 * Eligibility is intentionally independent of the current workspace and of
 * visual presentation. See docs/WINDOW_TRACKING.md for the documented policy.
 *
 * @param {Meta.Window} window - window to inspect
 * @returns {boolean} whether the window belongs in the taskbar
 */
export function isWindowEligible(window) {
    if (!window)
        return false;

    try {
        // Override-redirect windows are not managed toplevel windows. They
        // are used for menus, drag icons, and other internal Shell surfaces.
        if (window.is_override_redirect())
            return false;

        const windowType = window.get_window_type();
        if (!ELIGIBLE_WINDOW_TYPES.has(windowType))
            return false;

        // Meta.Window's is-alive state reports application responsiveness:
        // Mutter clears it when the client fails to answer a ping (see
        // meta_window_check_alive/delete.c in Mutter 51), and the native
        // window menu uses it only to offer a force-close dialog. An
        // unresponsive application is still a managed window, so it must
        // stay in the taskbar. Managedness is tracked through the window's
        // `unmanaged` signal instead.

        // Honor WM/NET_WM skip-taskbar hints, Shell's window-list hiding, and
        // Mutter's own forced skip-taskbar rules (docks, utilities, dialogs
        // with transient parents, etc.).
        if (window.is_skip_taskbar())
            return false;

        // Attached modal dialogs are visually part of their parent window.
        if (window.is_attached_dialog())
            return false;

        // Transient dialogs belong to their parent window. Mutter normally
        // marks them skip-taskbar as well; keep this explicit so filtering
        // does not depend on the order of Mutter's feature recalculation.
        if (DIALOG_WINDOW_TYPES.has(windowType) &&
            window.get_transient_for() !== null)
            return false;

        return true;
    } catch (error) {
        // The window may already be unmanaging/disposed while a signal is
        // being delivered. Such a window is never eligible.
        return false;
    }
}

/**
 * Snapshot of one eligible window's taskbar-relevant state.
 *
 * The entry is a plain model object. It does not own actors, ordering, or
 * layout; later phases subscribe to WindowTracker and the ordering model for
 * those concerns.
 */
export class WindowEntry {
    constructor(window, app = null) {
        this._window = window;
        this._app = null;
        this._appId = null;
        this._appName = null;
        this._icon = null;
        this._setApp(app);
        this._id = window.get_id();
        this._stableSequence = window.get_stable_sequence();
        this._title = window.get_title() ?? '';
        this._focused = false;
        this._minimized = Boolean(window.minimized);
        this._maximized = Boolean(window.is_maximized());
        this._onAllWorkspaces = Boolean(window.is_on_all_workspaces());
        this._workspace = this._onAllWorkspaces
            ? null
            : window.get_workspace() ?? null;
        this._workspaceIndex = this._workspace?.index() ?? -1;
    }

    get window() {
        return this._window;
    }

    get id() {
        return this._id;
    }

    get stableSequence() {
        return this._stableSequence;
    }

    get title() {
        return this._title;
    }

    get app() {
        return this._app;
    }

    get appId() {
        return this._appId;
    }

    get appName() {
        return this._appName;
    }

    get icon() {
        return this._icon ?? FALLBACK_ICON;
    }

    /**
     * Create a panel icon actor for this window.
     *
     * Callers must recreate or rebind the actor after
     * `window-changed(entry, "app")`, because a Shell.App icon actor remains
     * bound to the app object it was created from.
     *
     * @param {number} size - requested icon size in pixels
     * @returns {Clutter.Actor} icon actor owned by the caller
     */
    createIconTexture(size) {
        if (this._app) {
            try {
                const actor = this._app.create_icon_texture(size);
                if (actor)
                    return actor;
            } catch (error) {
                // Fall through to a generic St.Icon.
            }
        }

        return new St.Icon({
            gicon: this.icon,
            icon_size: size,
        });
    }

    /**
     * Workspace containing this window, or null when it is on all workspaces.
     *
     * @returns {Meta.Workspace | null} the window's workspace
     */
    get workspace() {
        return this._workspace;
    }

    get workspaceIndex() {
        return this._workspaceIndex;
    }

    get onAllWorkspaces() {
        return this._onAllWorkspaces;
    }

    get focused() {
        return this._focused;
    }

    get minimized() {
        return this._minimized;
    }

    get maximized() {
        return this._maximized;
    }

    _setTitle(title) {
        if (this._title === title)
            return false;
        this._title = title;
        return true;
    }

    _setApp(app) {
        const normalized = app ?? null;
        const appId = readAppId(normalized);
        const appName = readAppName(normalized);
        const icon = readAppIcon(normalized);

        if (this._app === normalized &&
            this._appId === appId &&
            this._appName === appName &&
            iconsEqual(this._icon, icon)) {
            return false;
        }

        this._app = normalized;
        this._appId = appId;
        this._appName = appName;
        this._icon = icon;
        return true;
    }

    _setFocused(focused) {
        if (this._focused === focused)
            return false;
        this._focused = focused;
        return true;
    }

    _setMinimized(minimized) {
        if (this._minimized === minimized)
            return false;
        this._minimized = minimized;
        return true;
    }

    _setMaximized(maximized) {
        if (this._maximized === maximized)
            return false;
        this._maximized = maximized;
        return true;
    }

    _setOnAllWorkspaces(onAllWorkspaces) {
        if (this._onAllWorkspaces === onAllWorkspaces)
            return false;
        this._onAllWorkspaces = onAllWorkspaces;
        return true;
    }

    _setWorkspace(workspace, workspaceIndex) {
        const normalizedWorkspace = workspace ?? null;
        const normalizedIndex = normalizedWorkspace === null
            ? -1
            : workspaceIndex ?? normalizedWorkspace.index();

        if (this._workspace === normalizedWorkspace &&
            this._workspaceIndex === normalizedIndex) {
            return false;
        }

        this._workspace = normalizedWorkspace;
        this._workspaceIndex = normalizedIndex;
        return true;
    }
}

/**
 * Discovers and tracks all eligible Mutter windows.
 *
 * Events emitted:
 * - `window-added(entry)`
 * - `window-removed(entry)`
 * - `window-changed(entry, property)` where property is one of
 *   `title`, `app`, `workspace`, `on-all-workspaces`, `focused`,
 *   `minimized`, `maximized`. `app` covers Shell.App object/id/name/icon
 *   changes; `workspace` covers workspace object or index changes.
 * - `focused-window-changed(newEntry, oldEntry)`
 * - `workspaces-changed()`
 * - `active-workspace-changed(workspace)`
 *
 * Focus is resolved through transient dialogs: a focused dialog that is not a
 * taskbar entry keeps its eligible transient ancestor focused, matching
 * Shell.WindowTracker's focus-app behavior.
 */
export class WindowTracker extends EventEmitter {
    constructor() {
        super();

        this._display = null;
        this._workspaceManager = null;
        this._shellWindowTracker = null;
        this._displaySignalIds = [];
        this._workspaceSignalIds = [];
        this._trackerSignalIds = [];
        // Maps are keyed by Meta.Window.get_id() so duplicate discovery or
        // wrapper re-creation cannot create duplicate entries or handlers.
        this._windowSignals = new Map();
        this._pendingEvaluations = new Map();
        this._appRefreshSourceId = 0;
        this._entries = new Map();
        this._focusedEntry = null;
        this._active = false;
        this._destroyed = false;

        try {
            this._start();
        } catch (error) {
            this.destroy();
            throw error;
        }
    }

    get active() {
        return this._active && !this._destroyed;
    }

    /** @returns {WindowEntry[]} current eligible entries in discovery order */
    get entries() {
        return Array.from(this._entries.values());
    }

    get windowCount() {
        return this._entries.size;
    }

    get focusedEntry() {
        return this._focusedEntry;
    }

    /**
     * Mutter's current focus window, including excluded transient dialogs.
     *
     * Use focusedEntry for the eligible taskbar item: a focused transient
     * dialog is represented by its taskbar parent there.
     *
     * @returns {Meta.Window | null} raw Mutter focus window
     */
    get focusedWindow() {
        return this._active ? this._display?.focus_window ?? null : null;
    }

    /** @returns {Meta.Workspace[]} current workspaces in index order */
    get workspaces() {
        if (!this._active || !this._workspaceManager)
            return [];

        const workspaces = [];
        const count = this._workspaceManager.get_n_workspaces();
        for (let index = 0; index < count; index++) {
            const workspace =
                this._workspaceManager.get_workspace_by_index(index);
            if (workspace)
                workspaces.push(workspace);
        }
        return workspaces;
    }

    get workspaceCount() {
        if (!this._active || !this._workspaceManager)
            return 0;
        return this._workspaceManager.get_n_workspaces();
    }

    get activeWorkspace() {
        if (!this._active || !this._workspaceManager)
            return null;
        return this._workspaceManager.get_active_workspace();
    }

    get activeWorkspaceIndex() {
        if (!this._active || !this._workspaceManager)
            return -1;
        return this._workspaceManager.get_active_workspace_index();
    }

    /**
     * @param {Meta.Window} window - window to look up
     * @returns {WindowEntry | null} tracked entry for the window
     */
    getEntry(window) {
        if (!window)
            return null;

        const id = this._getWindowId(window);
        if (id === null)
            return null;
        return this._entries.get(id) ?? null;
    }

    /**
     * @param {number} id - Meta.Window.get_id() value
     * @returns {WindowEntry | null} tracked entry for the id
     */
    getEntryById(id) {
        return this._entries.get(id) ?? null;
    }

    destroy() {
        if (this._destroyed)
            return;

        this._destroyed = true;
        this._active = false;

        for (const pending of this._pendingEvaluations.values()) {
            try {
                GLib.source_remove(pending.sourceId);
            } catch (error) {
                // The idle source may already have run or been removed.
            }
        }
        this._pendingEvaluations.clear();

        if (this._appRefreshSourceId) {
            try {
                GLib.source_remove(this._appRefreshSourceId);
            } catch (error) {
                // The idle source may already have run or been removed.
            }
            this._appRefreshSourceId = 0;
        }

        for (const record of this._windowSignals.values())
            this._disconnectSignals(record.window, record.signalIds);
        this._windowSignals.clear();

        this._disconnectSignals(this._display, this._displaySignalIds);
        this._disconnectSignals(
            this._workspaceManager, this._workspaceSignalIds);
        this._disconnectSignals(
            this._shellWindowTracker, this._trackerSignalIds);
        this._displaySignalIds = [];
        this._workspaceSignalIds = [];
        this._trackerSignalIds = [];

        this._entries.clear();
        this._focusedEntry = null;
        this._display = null;
        this._workspaceManager = null;
        this._shellWindowTracker = null;

        this.disconnectAll();
    }

    /**
     * Connect to Shell/Mutter facilities and seed entries from the current
     * window set. Discovery uses list_all_windows(), never MRU tab order.
     *
     * @private
     */
    _start() {
        this._display = global.display;
        this._workspaceManager = global.workspace_manager;
        this._shellWindowTracker = Shell.WindowTracker.get_default();

        if (!this._display || !this._workspaceManager ||
            !this._shellWindowTracker) {
            throw new Error(
                'GNOME Shell window management facilities are unavailable');
        }

        this._displaySignalIds.push(this._display.connect(
            'window-created', (_display, window) =>
                this._onWindowCreated(window)));
        this._displaySignalIds.push(this._display.connect(
            'notify::focus-window', () => this._onFocusWindowChanged()));

        this._trackerSignalIds.push(this._shellWindowTracker.connect(
            'tracked-windows-changed', () =>
                this._onTrackedWindowsChanged()));

        this._workspaceSignalIds.push(this._workspaceManager.connect(
            'notify::n-workspaces', () =>
                this._onWorkspaceListChanged()));
        this._workspaceSignalIds.push(this._workspaceManager.connect(
            'workspaces-reordered', () =>
                this._onWorkspaceListChanged()));
        this._workspaceSignalIds.push(this._workspaceManager.connect(
            'active-workspace-changed', () =>
                this._onActiveWorkspaceChanged()));

        this._active = true;

        // Initial discovery uses list_all_windows(), which includes managed
        // windows on every workspace and sticky windows. get_tab_list() is
        // MRU-ordered and therefore is not used for discovery.
        for (const window of this._display.list_all_windows())
            this._watchWindow(window, false);
    }

    _getWindowId(window) {
        try {
            const id = window.get_id();
            return id === undefined ? null : id;
        } catch (error) {
            return null;
        }
    }

    /**
     * Attach lifecycle/state handlers to one Mutter window.
     *
     * @param {Meta.Window} window - window to watch
     * @param {boolean} deferEvaluation - defer the first eligibility check
     * @returns {number | null} Meta window id, or null when untrackable
     * @private
     */
    _watchWindow(window, deferEvaluation) {
        const id = this._getWindowId(window);
        if (id === null)
            return null;

        if (this._windowSignals.has(id))
            return id;

        try {
            if (window.is_override_redirect())
                return null;
        } catch (error) {
            return null;
        }

        const record = {
            window,
            signalIds: [],
        };
        const connect = (signal, callback) => {
            try {
                record.signalIds.push(window.connect(signal, callback));
            } catch (error) {
                // A window that is already going away cannot be tracked.
            }
        };

        connect('unmanaged', () =>
            this._onWindowUnmanaged(id, window));
        connect('notify::skip-taskbar', () => {
            this._reevaluateWindow(window);
            this._onFocusWindowChanged();
        });
        connect('notify::window-type', () =>
            this._reevaluateWindow(window));
        connect('notify::title', () =>
            this._onWindowTitleChanged(id, window));
        connect('workspace-changed', () =>
            this._onWindowWorkspaceChanged(id, window));
        connect('notify::on-all-workspaces', () =>
            this._onWindowWorkspaceChanged(id, window));
        connect('notify::minimized', () =>
            this._onWindowMinimizedChanged(id, window));
        connect('notify::maximized-horizontally', () =>
            this._onWindowMaximizedChanged(id, window));
        connect('notify::maximized-vertically', () =>
            this._onWindowMaximizedChanged(id, window));

        this._windowSignals.set(id, record);

        if (deferEvaluation)
            this._scheduleWindowEvaluation(id);
        else
            this._reevaluateWindow(window);

        return id;
    }

    /**
     * Evaluate a new window on idle, after Wayland properties have settled.
     *
     * @param {number} id - Meta window id
     * @private
     */
    _scheduleWindowEvaluation(id) {
        if (this._pendingEvaluations.has(id))
            return;

        const sourceId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            const pending = this._pendingEvaluations.get(id);
            if (pending && pending.sourceId === sourceId)
                this._pendingEvaluations.delete(id);

            if (!this._active || !this._windowSignals.has(id))
                return GLib.SOURCE_REMOVE;

            const record = this._windowSignals.get(id);
            if (record)
                this._reevaluateWindow(record.window);
            return GLib.SOURCE_REMOVE;
        });

        this._pendingEvaluations.set(id, {sourceId});
    }

    _cancelPendingEvaluation(id) {
        const pending = this._pendingEvaluations.get(id);
        if (!pending)
            return;

        this._pendingEvaluations.delete(id);
        try {
            GLib.source_remove(pending.sourceId);
        } catch (error) {
            // The idle source may already have completed.
        }
    }

    _disconnectSignals(owner, signalIds) {
        if (!owner)
            return;

        for (const signalId of signalIds) {
            try {
                owner.disconnect(signalId);
            } catch (error) {
                // Ignore already-disconnected or disposed objects.
            }
        }
        signalIds.length = 0;
    }

    _detachWindowSignals(id) {
        const record = this._windowSignals.get(id);
        if (!record)
            return;

        this._windowSignals.delete(id);
        this._disconnectSignals(record.window, record.signalIds);
    }

    _onWindowCreated(window) {
        if (!this._active || !window)
            return;

        // At window-created time, Wayland properties such as window type,
        // skip-taskbar, transient parent, and title may not be set yet.
        // Attach signals immediately and evaluate eligibility on idle.
        this._watchWindow(window, true);
    }

    _onWindowUnmanaged(id, window) {
        this._cancelPendingEvaluation(id);

        const entry = this._entries.get(id);
        if (entry)
            this._removeEntry(id, entry);

        this._detachWindowSignals(id);
    }

    /**
     * Re-check eligibility and add or remove the entry accordingly.
     *
     * @param {Meta.Window} window - window to evaluate
     * @private
     */
    _reevaluateWindow(window) {
        const id = this._getWindowId(window);
        if (id === null || !this._active || !this._windowSignals.has(id))
            return;

        if (this._pendingEvaluations.has(id))
            return;

        const entry = this._entries.get(id);
        if (isWindowEligible(window)) {
            if (!entry)
                this._addEntry(window, id);
        } else if (entry) {
            this._removeEntry(id, entry);
        }
    }

    /**
     * Create and publish the entry for a newly eligible window.
     *
     * @param {Meta.Window} window - eligible window
     * @param {number} id - Meta window id
     * @private
     */
    _addEntry(window, id) {
        if (this._entries.has(id))
            return;

        let entry;
        try {
            entry = new WindowEntry(window, this._getWindowApp(window));
        } catch (error) {
            return;
        }

        const focusWindow = this._display?.focus_window ?? null;
        const focused = focusWindow !== null &&
            this._getWindowId(
                this._resolveFocusedWindow(focusWindow, id)) === id;
        if (focused)
            entry._setFocused(true);

        this._entries.set(id, entry);
        this.emit('window-added', entry);

        if (focused && this._focusedEntry !== entry) {
            const oldEntry = this._focusedEntry;
            if (oldEntry && oldEntry._setFocused(false))
                this.emit('window-changed', oldEntry, 'focused');

            this._focusedEntry = entry;
            this.emit('focused-window-changed', entry, oldEntry);
        }
    }

    /**
     * Remove an entry and reconcile focus if it was the focused one.
     *
     * @param {number} id - Meta window id
     * @param {WindowEntry} entry - entry to remove
     * @private
     */
    _removeEntry(id, entry) {
        if (this._entries.get(id) !== entry)
            return;

        this._entries.delete(id);

        const wasFocused = this._focusedEntry === entry;
        entry._setFocused(false);
        if (wasFocused)
            this._focusedEntry = null;

        this.emit('window-removed', entry);

        if (wasFocused) {
            const newEntry = this._findFocusedEntry();
            if (newEntry && newEntry._setFocused(true))
                this.emit('window-changed', newEntry, 'focused');

            this._focusedEntry = newEntry;
            this.emit('focused-window-changed', newEntry, entry);
        }
    }

    _onWindowTitleChanged(id, window) {
        const entry = this._entries.get(id);
        if (!entry)
            return;

        let title;
        try {
            title = window.get_title() ?? '';
        } catch (error) {
            return;
        }

        if (entry._setTitle(title))
            this.emit('window-changed', entry, 'title');
    }

    _onWindowWorkspaceChanged(id, window) {
        const entry = this._entries.get(id);
        if (!entry)
            return;

        this._refreshEntryWorkspace(entry, window);
    }

    _refreshEntryWorkspace(entry, window) {
        let onAllWorkspaces, workspace, workspaceIndex;
        try {
            onAllWorkspaces = Boolean(window.is_on_all_workspaces());
            workspace = onAllWorkspaces
                ? null
                : window.get_workspace() ?? null;
            workspaceIndex = workspace?.index() ?? -1;
        } catch (error) {
            return;
        }

        if (entry._setOnAllWorkspaces(onAllWorkspaces))
            this.emit('window-changed', entry, 'on-all-workspaces');

        if (entry._setWorkspace(workspace, workspaceIndex))
            this.emit('window-changed', entry, 'workspace');
    }

    _onWindowMinimizedChanged(id, window) {
        const entry = this._entries.get(id);
        if (!entry)
            return;

        let minimized;
        try {
            minimized = Boolean(window.minimized);
        } catch (error) {
            return;
        }

        if (entry._setMinimized(minimized))
            this.emit('window-changed', entry, 'minimized');
    }

    _onWindowMaximizedChanged(id, window) {
        const entry = this._entries.get(id);
        if (!entry)
            return;

        let maximized;
        try {
            maximized = Boolean(window.is_maximized());
        } catch (error) {
            return;
        }

        if (entry._setMaximized(maximized))
            this.emit('window-changed', entry, 'maximized');
    }

    _onWorkspaceListChanged() {
        if (!this._active)
            return;

        for (const entry of this._entries.values())
            this._refreshEntryWorkspace(entry, entry.window);

        this.emit('workspaces-changed');
    }

    _onActiveWorkspaceChanged() {
        if (!this._active)
            return;

        this.emit('active-workspace-changed', this.activeWorkspace);
    }

    _onFocusWindowChanged() {
        if (!this._active)
            return;

        const newEntry = this._findFocusedEntry();
        const oldEntry = this._focusedEntry;

        if (newEntry === oldEntry)
            return;

        if (oldEntry && oldEntry._setFocused(false))
            this.emit('window-changed', oldEntry, 'focused');

        if (newEntry && newEntry._setFocused(true))
            this.emit('window-changed', newEntry, 'focused');

        this._focusedEntry = newEntry;
        this.emit('focused-window-changed', newEntry, oldEntry);
    }

    /**
     * Resolve Mutter's focus window to the eligible window it belongs to.
     *
     * Transient dialogs (and other skip-taskbar windows) are intentionally not
     * taskbar entries, but focusing one must keep its taskbar parent focused.
     * This mirrors Shell.WindowTracker's focus-app resolution, which follows
     * `get_transient_for()` while the focus window is skip-taskbar. Windows
     * without an eligible ancestor resolve to null.
     *
     * @param {Meta.Window} window - Mutter focus window
     * @param {number | null} candidateId - id treated as eligible even before
     *   its entry is published
     * @returns {Meta.Window | null} eligible window or null
     * @private
     */
    _resolveFocusedWindow(window, candidateId = null) {
        let current = window;
        const visited = new Set();

        while (current) {
            const id = this._getWindowId(current);
            if (id === null)
                return null;

            // Guard against a malformed transient cycle.
            if (visited.has(id))
                return null;
            visited.add(id);

            if (this._entries.has(id) || id === candidateId)
                return current;

            try {
                current = current.get_transient_for();
            } catch (error) {
                // The parent may already be disposed.
                current = null;
            }
        }

        return null;
    }

    /**
     * @returns {WindowEntry | null} entry for Mutter's current focus window or
     *   for the eligible ancestor of a focused transient window
     * @private
     */
    _findFocusedEntry() {
        if (!this._display)
            return null;

        const focusWindow = this._resolveFocusedWindow(
            this._display.focus_window ?? null);
        if (!focusWindow)
            return null;

        const id = this._getWindowId(focusWindow);
        if (id === null)
            return null;
        return this._entries.get(id) ?? null;
    }

    _getWindowApp(window) {
        try {
            return this._shellWindowTracker?.get_window_app(window) ?? null;
        } catch (error) {
            return null;
        }
    }

    _onTrackedWindowsChanged() {
        if (!this._active || this._appRefreshSourceId)
            return;

        // GNOME Shell emits tracked-windows-changed for title updates as well
        // as application changes. Coalesce full refreshes into one idle pass.
        this._appRefreshSourceId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._appRefreshSourceId = 0;
            if (!this._active)
                return GLib.SOURCE_REMOVE;

            this._refreshTrackedApplications();
            return GLib.SOURCE_REMOVE;
        });
    }

    /**
     * Refresh app object/id/name/icon for every entry after a coalesced
     * tracked-windows-changed notification.
     *
     * @private
     */
    _refreshTrackedApplications() {
        if (!this._active)
            return;

        for (const entry of [...this._entries.values()]) {
            if (!this._active)
                return;
            if (this._entries.get(entry.id) !== entry)
                continue;

            const app = this._getWindowApp(entry.window);
            if (entry._setApp(app))
                this.emit('window-changed', entry, 'app');
        }
    }
}
