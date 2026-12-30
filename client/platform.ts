export const MAC = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform);
/** What to hold to aim without a mouse. A Mac never says when Caps Lock is let go, only when its light changes. */
export const AIM_KEY = MAC ? 'Left Option' : 'Caps Lock or Left Alt';
