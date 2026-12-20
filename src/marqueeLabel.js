import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

const TICK_INTERVAL_MS = 16;

/**
 * Horizontally clipped single-line title with continuous marquee scrolling.
 *
 * Two copies of the text are laid out with a blank gap between them. The
 * inner box is translated from 0 to -(text width + gap), at which point the
 * second copy occupies exactly the starting position of the first, so
 * restarting at 0 is seamless and has no pause.
 *
 * Edge fading is drawn by two gradient overlays whose color matches the
 * surface behind the title. The owner supplies that color through
 * `setFadeColor()`.
 */
export class MarqueeLabel extends St.Widget {
    static {
        GObject.registerClass(this);
    }

    /**
     * @param {object} [params] - options
     * @param {number} [params.width] - fixed viewport width
     * @param {number} [params.height] - fixed viewport height
     * @param {number} [params.gap] - blank gap between repeated text
     * @param {number} [params.speed] - scroll speed in pixels per second
     * @param {number} [params.fadeWidth] - width of each edge fade
     */
    constructor({
        width = 64,
        height = 16,
        gap = 24,
        speed = 30,
        fadeWidth = 10,
    } = {}) {
        super({
            style_class: 'gnome-minitaskbar-title-viewport',
            clip_to_allocation: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._viewportWidth = width;
        this._gap = gap;
        this._speed = speed;
        this._fadeWidth = fadeWidth;
        this._text = '';
        this._textWidth = 0;
        this._period = 0;
        this._enabled = false;
        this._sourceId = 0;
        this._startUs = 0;
        this._destroyed = false;

        this.set_size(width, height);

        this._box = new St.BoxLayout({
            y_align: Clutter.ActorAlign.CENTER,
        });
        this.add_child(this._box);

        this._label = new St.Label({
            style_class: 'gnome-minitaskbar-title',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._repeat = new St.Label({
            style_class: 'gnome-minitaskbar-title',
            y_align: Clutter.ActorAlign.CENTER,
            margin_left: gap,
        });
        this._box.add_child(this._label);
        this._box.add_child(this._repeat);

        this._leftFade = new St.Widget({
            style_class: 'gnome-minitaskbar-title-fade',
            reactive: false,
        });
        this._rightFade = new St.Widget({
            style_class: 'gnome-minitaskbar-title-fade',
            reactive: false,
        });
        this._leftFade.set_size(fadeWidth, height);
        this._rightFade.set_size(fadeWidth, height);
        this._rightFade.set_position(width - fadeWidth, 0);
        this.add_child(this._leftFade);
        this.add_child(this._rightFade);
        this._leftFade.hide();
        this._rightFade.hide();
    }

    /** @returns {number} fixed viewport width */
    get viewportWidth() {
        return this._viewportWidth;
    }

    /** @returns {string} current raw text */
    get text() {
        return this._text;
    }

    /** @returns {number} measured single-copy text width */
    get textWidth() {
        return this._textWidth;
    }

    /** @returns {number} marquee period (text width + gap) */
    get period() {
        return this._period;
    }

    /** @returns {number} blank gap between repeated text copies */
    get gap() {
        return this._gap;
    }

    /** @returns {boolean} whether the marquee timeout is running */
    get scrolling() {
        return this._sourceId !== 0;
    }

    /** @returns {number} current scroll offset in pixels */
    get offset() {
        return this._destroyed ? 0 : -this._box.translation_x;
    }

    /** @returns {boolean} whether edge fades are currently shown */
    get fadesVisible() {
        return this._destroyed ? false : this._leftFade.visible;
    }

    /** @returns {St.Widget | null} left edge fade actor */
    get leftFade() {
        return this._destroyed ? null : this._leftFade;
    }

    /** @returns {St.Widget | null} right edge fade actor */
    get rightFade() {
        return this._destroyed ? null : this._rightFade;
    }

    /**
     * @param {string} text - title to display
     */
    setText(text) {
        if (this._destroyed)
            return;

        const value = text ?? '';
        if (this._text === value)
            return;

        this._text = value;
        this._label.text = value;
        this._repeat.text = value;
        this._restart();
    }

    /**
     * Enable scrolling only while the owning window is focused.
     *
     * @param {boolean} enabled - whether the marquee may run
     */
    setScrollingEnabled(enabled) {
        if (this._destroyed)
            return;

        const value = Boolean(enabled);
        if (this._enabled === value)
            return;

        this._enabled = value;
        this._restart();
    }

    /**
     * Set the color behind the title so edge fades blend into it.
     *
     * @param {object} color - object with red/green/blue in the 0-255 range
     */
    setFadeColor({red = 0, green = 0, blue = 0} = {}) {
        if (this._destroyed)
            return;

        const rgba = alpha =>
            `rgba(${red}, ${green}, ${blue}, ${alpha})`;

        this._leftFade.set_style(
            'background-gradient-direction: horizontal;' +
            `background-gradient-start: ${rgba(1)};` +
            `background-gradient-end: ${rgba(0)};`);
        this._rightFade.set_style(
            'background-gradient-direction: horizontal;' +
            `background-gradient-start: ${rgba(0)};` +
            `background-gradient-end: ${rgba(1)};`);
    }

    destroy() {
        if (this._destroyed)
            return;

        // Only cancel the timer here. Touching the actors (resetting the
        // translation or hiding fades) would queue another relayout that can
        // outlive the destroyed subtree and trigger Clutter allocation
        // criticals during teardown.
        if (this._sourceId) {
            GLib.source_remove(this._sourceId);
            this._sourceId = 0;
        }
        this._destroyed = true;
        super.destroy();
    }

    _restart() {
        this._stop();

        if (!this._enabled || this._text === '')
            return;

        const [, textWidth] = this._label.get_preferred_width(-1);
        this._textWidth = textWidth;
        this._period = textWidth + this._gap;

        if (textWidth <= this._viewportWidth)
            return;

        this._leftFade.show();
        this._rightFade.show();

        this._startUs = GLib.get_monotonic_time();
        this._sourceId = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT, TICK_INTERVAL_MS, () => {
                this._tick();
                return GLib.SOURCE_CONTINUE;
            });
    }

    _tick() {
        const elapsed = (GLib.get_monotonic_time() - this._startUs) / 1e6;
        this._box.translation_x = -((elapsed * this._speed) % this._period);
    }

    _stop() {
        if (this._sourceId) {
            GLib.source_remove(this._sourceId);
            this._sourceId = 0;
        }

        this._box.translation_x = 0;
        this._leftFade.hide();
        this._rightFade.hide();
    }
}
