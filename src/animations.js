import Clutter from 'gi://Clutter';

/**
 * Shared animation timings and easing for taskbar transitions.
 *
 * Durations are in milliseconds. GNOME Shell may scale them according to the
 * user's animation settings; the shell's `ease()` helper applies that.
 *
 * @readonly
 * @enum {number}
 */
export const ANIMATION = {
    /** Icon growth when a window opens. */
    OPEN_MS: 200,
    /** Icon shrink when a window closes. */
    CLOSE_MS: 180,
    /** Focus pill expanding around the title. */
    PILL_EXPAND_MS: 200,
    /** Focus pill retracting. */
    PILL_RETRACT_MS: 160,
    /** Displacement of neighboring items after a layout change. */
    MOVE_MS: 200,
    /** Overflow button appearance/disappearance. */
    OVERFLOW_MS: 150,
};

/** Easing for entering, expanding, and settling transitions. */
export const EASING = Clutter.AnimationMode.EASE_OUT_QUAD;

/** Easing for items leaving the taskbar. */
export const EASING_IN = Clutter.AnimationMode.EASE_IN_QUAD;
