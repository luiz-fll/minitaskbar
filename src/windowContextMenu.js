import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {domain} from 'gettext';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

// Standard window-management vocabulary comes from GNOME Shell's own
// translation domain so the menu uses the same words as the Shell's window
// menu. Workspace numbering has no Shell msgid; Mutter owns the generated
// workspace name "Workspace %d".
const ShellTranslations = domain('gnome-shell');
const MutterTranslations = domain('mutter');

/**
 * Workspace entry in the context menu's workspace list.
 *
 * The dot ornament marks the workspace that currently contains the window.
 */
export class WorkspaceMenuItem extends PopupMenu.PopupBaseMenuItem {
    static {
        GObject.registerClass(this);
    }

    /**
     * @param {Meta.Workspace} workspace - workspace represented by this item
     * @param {string} text - visible label
     * @param {boolean} current - whether the window is on this workspace
     */
    constructor(workspace, text, current) {
        super();

        this._workspace = workspace;
        this.label = new St.Label({
            text,
            y_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this.add_child(this.label);
        this.label_actor = this.label;
        this.setOrnament(
            current ? PopupMenu.Ornament.DOT : PopupMenu.Ornament.HIDDEN);
    }

    /** @returns {Meta.Workspace} workspace represented by this item */
    get workspace() {
        return this._workspace;
    }

    /** @returns {boolean} whether the dot ornament is shown */
    get current() {
        return this._ornament === PopupMenu.Ornament.DOT;
    }
}

/**
 * Context menu for one taskbar window.
 *
 * Owns a PopupMenu anchored to the window's button. The owning taskbar is
 * responsible for destroying it when another menu opens or the extension is
 * disabled.
 */
export class WindowContextMenu {
    /**
     * @param {WindowButton} button - source button
     */
    constructor(button) {
        this._button = button;
        this._entry = button.entry;
        this._window = this._entry.window;
        this._workspaceItems = [];
        this._unmanaged = false;
        this._unmanagedId = 0;

        // The menu is a snapshot and stays open while the window may close.
        // `unmanaged` is Mutter's authoritative "no longer managed" signal
        // (it is unrelated to application responsiveness).
        try {
            this._unmanagedId = this._window.connect('unmanaged', () => {
                this._unmanaged = true;
                this._menu?.close();
            });
        } catch (error) {
            // A window that is already going away cannot be watched.
        }

        this._menu = new PopupMenu.PopupMenu(button, 0.5, St.Side.TOP);
        this._menu.actor.add_style_class_name(
            'gnome-minitaskbar-context-menu');
        this._menu.actor.hide();
        Main.uiGroup.add_child(this._menu.actor);
        Main.panel.menuManager.addMenu(this._menu);

        this._build();
    }

    /** @returns {WindowButton} source button */
    get sourceButton() {
        return this._button;
    }

    /** @returns {PopupMenu.PopupMenu | null} underlying menu */
    get menu() {
        return this._menu;
    }

    /** @returns {PopupMenu.PopupMenuItem | null} minimize/restore item */
    get minimizeItem() {
        return this._minimizeItem;
    }

    /** @returns {PopupMenu.PopupMenuItem | null} maximize/unmaximize item */
    get maximizeItem() {
        return this._maximizeItem;
    }

    /** @returns {PopupMenu.PopupMenuItem | null} close item */
    get closeItem() {
        return this._closeItem;
    }

    /** @returns {WorkspaceMenuItem[]} workspace entries in index order */
    get workspaceItems() {
        return this._workspaceItems.slice();
    }

    /** Open the menu below its source button. */
    open() {
        this._menu?.open();
    }

    /** Close and destroy the menu and its items. */
    destroy() {
        if (this._unmanagedId) {
            try {
                this._window?.disconnect(this._unmanagedId);
            } catch (error) {
                // The window may already be disposed.
            }
            this._unmanagedId = 0;
        }

        if (!this._menu)
            return;

        const menu = this._menu;
        this._menu = null;
        this._window = null;
        this._minimizeItem = null;
        this._maximizeItem = null;
        this._closeItem = null;
        this._workspaceItems = [];
        menu.destroy();
    }

    /**
     * Build the menu items from the window's state at open time.
     *
     * The menu intentionally does not live-update; actions re-check the
     * window when activated.
     *
     * @private
     */
    _build() {
        const window = this._window;

        const minimized = window.minimized;
        this._minimizeItem = this._menu.addAction(
            minimized
                ? ShellTranslations.gettext('Restore')
                : ShellTranslations.gettext('Hide'),
            () => this._minimizeOrRestore());
        // Restoring a minimized window stays available even if minimizing is
        // not supported.
        if (!minimized && !window.can_minimize())
            this._minimizeItem.setSensitive(false);

        this._maximizeItem = this._menu.addAction(
            window.is_maximized()
                ? ShellTranslations.gettext('Restore')
                : ShellTranslations.gettext('Maximize'),
            () => this._maximizeOrUnmaximize());
        if (!window.can_maximize())
            this._maximizeItem.setSensitive(false);

        this._menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        this._closeItem = this._menu.addAction(
            ShellTranslations.gettext('Close'),
            () => this._closeWindow());
        if (!window.can_close())
            this._closeItem.setSensitive(false);

        this._menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        // Workspace names reuse Mutter's "Workspace %d" msgid. The list is
        // shown directly in the menu (no submenu) so every workspace is one
        // click away.
        const workspaceManager = global.workspace_manager;
        const windowWorkspaceIndex = this._entry.onAllWorkspaces
            ? -1
            : this._entry.workspaceIndex;

        for (let index = 0;
            index < workspaceManager.get_n_workspaces();
            index++) {
            const workspace =
                workspaceManager.get_workspace_by_index(index);
            const item = new WorkspaceMenuItem(
                workspace,
                MutterTranslations.gettext('Workspace %d')
                    .replace('%d', String(index + 1)),
                index === windowWorkspaceIndex);
            item.connect('activate', () =>
                this._moveToWorkspace(workspace));
            this._menu.addMenuItem(item);
            this._workspaceItems.push(item);
        }
    }

    /**
     * Whether the target window is still managed. The menu is a snapshot, so
     * the window may have been closed while it stayed open. Application
     * responsiveness is deliberately not part of this check.
     *
     * @returns {boolean} whether actions may run
     */
    _isWindowUsable() {
        return Boolean(this._window) && !this._unmanaged;
    }

    /**
     * Re-check one window capability immediately before an action.
     *
     * @param {string} method - Meta.Window capability method
     * @returns {boolean} whether the action is currently allowed
     */
    _can(method) {
        if (!this._isWindowUsable())
            return false;

        try {
            return Boolean(this._window[method]());
        } catch (error) {
            return false;
        }
    }

    /** @private */
    _minimizeOrRestore() {
        if (!this._isWindowUsable())
            return;

        const window = this._window;
        const timestamp = global.get_current_time();

        if (window.minimized) {
            window.unminimize();
            Main.activateWindow(window, timestamp);
        } else if (this._can('can_minimize')) {
            window.minimize();
        }
    }

    /** @private */
    _maximizeOrUnmaximize() {
        if (!this._can('can_maximize'))
            return;

        const window = this._window;
        if (window.minimized)
            window.unminimize();

        if (window.is_maximized())
            window.unmaximize();
        else
            window.maximize();
    }

    /** @private */
    _closeWindow() {
        if (!this._can('can_close'))
            return;

        this._window.delete(global.get_current_time());
    }

    /**
     * Move the window to a workspace. The user follows only when the window
     * was focused.
     *
     * @param {Meta.Workspace} workspace - destination
     * @private
     */
    _moveToWorkspace(workspace) {
        if (!this._menu || !workspace || !this._isWindowUsable())
            return;

        const timestamp = global.get_current_time();
        const wasFocused = global.display.focus_window === this._window;

        this._window.change_workspace(workspace);

        // Follow the window only when it was focused. Moving an inactive
        // window must leave the user's current workspace, focus, and window
        // activation untouched.
        if (wasFocused)
            workspace.activate(timestamp);
    }
}
