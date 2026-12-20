import Clutter from 'gi://Clutter';

/**
 * Shared animation timings and easing for taskbar transitions.
 *
 * Durations are in milliseconds. GNOME Shell may scale them according to the
 * user's animation settings; the shell's `ease()` helper applies that.
 */
export const ANIMATION = {
    OPEN_MS: 200,
    CLOSE_MS: 180,
    PILL_EXPAND_MS: 200,
    PILL_RETRACT_MS: 160,
    MOVE_MS: 200,
    OVERFLOW_MS: 150,
};

export const EASING = Clutter.AnimationMode.EASE_OUT_QUAD;
export const EASING_IN = Clutter.AnimationMode.EASE_IN_QUAD;
