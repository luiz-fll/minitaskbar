import cairo from 'cairo';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import PangoCairo from 'gi://PangoCairo';
import St from 'gi://St';

const TICK_INTERVAL_MS = 16;

/**
 * Horizontally clipped single-line title with continuous marquee scrolling.
 *
 * The title is drawn with Cairo/Pango into an St.DrawingArea. Two copies are
 * painted one period apart (text width plus a blank gap), so the loop is
 * seamless with no pause and no jump at the wrap point.
 *
 * Edge fading is a true alpha gradient applied as a mask to the drawn text,
 * not an overlay colored like the background. It therefore blends correctly
 * over the pill, the panel, and the transparent overview panel.
 */
export class MarqueeLabel extends St.DrawingArea {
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
            width,
            height,
        });

        this._viewportWidth = width;
        this._gap = gap;
        this._speed = speed;
        this._fadeWidth = fadeWidth;
        this._text = '';
        this._textWidth = 0;
        this._period = 0;
        this._offset = 0;
        this._enabled = false;
        this._sourceId = 0;
        this._startUs = 0;
        this._destroyed = false;
        this._textColor = null;
        this._fadeGradient = null;
        this._fadeGradientKey = '';

        this.connect('repaint', () => this._onRepaint());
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

    /** @returns {number} width of each edge fade */
    get fadeWidth() {
        return this._fadeWidth;
    }

    /** @returns {boolean} whether the marquee timeout is running */
    get scrolling() {
        return this._sourceId !== 0;
    }

    /** @returns {number} current scroll offset in pixels */
    get offset() {
        return this._offset;
    }

    /** @returns {boolean} whether edge fades are currently drawn */
    get fadesVisible() {
        return this._enabled && this._textWidth > this._viewportWidth;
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
     * Stop the marquee timeout before destroying the drawing area.
     */
    destroy() {
        if (this._destroyed)
            return;

        if (this._sourceId) {
            GLib.source_remove(this._sourceId);
            this._sourceId = 0;
        }
        this._offset = 0;
        this._destroyed = true;
        super.destroy();
    }

    /**
     * Re-arm the marquee after a text, focus, or style change.
     *
     * @private
     */
    _restart() {
        this._stop();

        if (!this._enabled || this._text === '')
            return;

        this._measure();
        this._start();
    }

    /**
     * Measure the single-copy text width with the widget's theme font.
     *
     * @private
     */
    _measure() {
        try {
            const context = this.create_pango_context();
            if (!context)
                return;

            const layout = new Pango.Layout({context});
            layout.set_font_description(this.get_theme_node().get_font());
            layout.set_text(this._text, -1);
            const [textWidth] = layout.get_pixel_size();

            this._textWidth = textWidth;
            this._period = textWidth + this._gap;
        } catch (error) {
            // The widget may not be styled yet; the repaint path retries.
        }
    }

    /**
     * Start the scroll timeout when the text is wider than the viewport.
     *
     * @private
     */
    _start() {
        if (this._sourceId || !this._enabled ||
            this._textWidth <= this._viewportWidth || this._period <= 0) {
            return;
        }

        this._offset = 0;
        this._startUs = GLib.get_monotonic_time();
        this._sourceId = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT, TICK_INTERVAL_MS, () => {
                this._tick();
                return GLib.SOURCE_CONTINUE;
            });
    }

    /**
     * Stop scrolling and reset the offset.
     *
     * @private
     */
    _stop() {
        if (this._sourceId) {
            GLib.source_remove(this._sourceId);
            this._sourceId = 0;
        }

        this._offset = 0;
        this.queue_repaint();
    }

    /**
     * Advance the marquee offset and request a repaint.
     *
     * @private
     */
    _tick() {
        const elapsed = (GLib.get_monotonic_time() - this._startUs) / 1e6;
        this._offset = (elapsed * this._speed) % this._period;
        this.queue_repaint();
    }

    /**
     * Acquire the Cairo context, draw, and always dispose the context.
     *
     * @private
     */
    _onRepaint() {
        if (this._destroyed || this._text === '')
            return;

        const cr = this.get_context();
        try {
            this._draw(cr);
        } finally {
            cr.$dispose();
        }
    }

    /**
     * Set the title text color.
     *
     * The owner supplies this while the item is inside the panel; the marquee
     * never queries the theme itself, so reparenting a closing item out of the
     * panel cannot produce "color not found" warnings.
     *
     * @param {object} color - red/green/blue/alpha in the 0-255 range
     */
    setTextColor(color) {
        if (!color || color.alpha === 0)
            return;

        this._textColor = color;
    }

    /**
     * @returns {object} color with red/green/blue/alpha in the 0-255 range
     */
    _getTextColor() {
        return this._textColor ??
            {red: 255, green: 255, blue: 255, alpha: 255};
    }

    /**
     * Horizontal alpha mask for the edge fade.
     *
     * A Cairo gradient pattern is context-independent, so it is cached while
     * the viewport width and fade width stay unchanged. The key includes the
     * current width because the pill animates its width during expansion.
     *
     * @param {number} width - current viewport width
     * @returns {object} cached Cairo linear gradient
     */
    _getFadeGradient(width) {
        const key = `${width}:${this._fadeWidth}`;
        if (this._fadeGradient && this._fadeGradientKey === key)
            return this._fadeGradient;

        const edge = this._fadeWidth / width;
        const gradient = new cairo.LinearGradient(0, 0, width, 0);
        gradient.addColorStopRGBA(0, 1, 1, 1, 0);
        gradient.addColorStopRGBA(edge, 1, 1, 1, 1);
        gradient.addColorStopRGBA(1 - edge, 1, 1, 1, 1);
        gradient.addColorStopRGBA(1, 1, 1, 1, 0);

        this._fadeGradient = gradient;
        this._fadeGradientKey = key;
        return gradient;
    }

    /**
     * Paint the title at the current offset and apply the edge-fade mask.
     *
     * @param {object} cr - Cairo context owned by the caller
     * @private
     */
    _draw(cr) {
        const width = this.get_width();
        const height = this.get_height();
        if (width <= 0 || height <= 0)
            return;

        // One Pango layout is reused for both text copies within this frame.
        // It is not cached across frames: a PangoLayout belongs to the
        // PangoContext it was created from, while the DrawingArea supplies a
        // fresh Cairo context per repaint. Rasterizing the shaped text into a
        // surface would need its own scale-factor-aware cache and invalidation
        // for font, color, text, and dimensions, which is not justified by the
        // cost of one short-line layout per frame.
        const themeNode = this.get_theme_node();
        const layout = PangoCairo.create_layout(cr);
        layout.set_font_description(themeNode.get_font());
        layout.set_text(this._text, -1);

        const [textWidth, textHeight] = layout.get_pixel_size();
        if (textWidth !== this._textWidth) {
            this._textWidth = textWidth;
            this._period = textWidth + this._gap;
            // A repaint is the first point where the real font is known.
            this._start();
        }

        const color = this._getTextColor();
        cr.setSourceRGBA(
            color.red / 255, color.green / 255, color.blue / 255,
            color.alpha / 255);

        const y = Math.round((height - textHeight) / 2);

        if (!this._enabled || textWidth <= width) {
            cr.moveTo(0, y);
            PangoCairo.show_layout(cr, layout);
            return;
        }

        cr.pushGroup();
        for (const x of [-this._offset, -this._offset + this._period]) {
            cr.moveTo(x, y);
            PangoCairo.show_layout(cr, layout);
        }
        const text = cr.popGroup();

        cr.setSource(text);
        cr.mask(this._getFadeGradient(width));
    }
}
