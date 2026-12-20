import GObject from 'gi://GObject';
import St from 'gi://St';

/**
 * One taskbar item representing a single eligible window.
 *
 * Phase 4 renders the application icon plus the focused/inactive state. The
 * focus pill, title marquee, tooltip, and pointer actions are added in later
 * phases.
 */
export class WindowButton extends St.Button {
    static {
        GObject.registerClass(this);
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

        this._syncFocused();
        this._syncIcon();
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
            this.accessible_name = this._entry.title;
            break;
        default:
            // Workspace, minimization, and maximization do not change the
            // Phase 4 icon-only presentation.
            break;
        }
    }

    _syncFocused() {
        if (this._entry.focused)
            this.add_style_pseudo_class('checked');
        else
            this.remove_style_pseudo_class('checked');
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
        this.set_child(actor);

        if (previous)
            previous.destroy();
    }
}
