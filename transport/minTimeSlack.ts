/**
 * Shared Build/Sign clock slack (seconds).
 * Build sets envelope minTime ≈ now − this; Sign refuses minTime further ahead than this.
 */
export const MIN_TIME_SLACK_SECONDS = 60;
