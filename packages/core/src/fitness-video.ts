/** Videos in Workouts (owner, 2026-12-23): one minute each, form checks kept 90 days, 10 GB for each business. */
export const VIDEO_MAX_SECONDS = 60;
export const FORM_CHECK_KEEP_DAYS = 90;
export const VIDEO_SPACE_BYTES = 10 * 1024 ** 3;
/** The video as it comes from the phone, before the server makes it smaller. */
export const VIDEO_UPLOAD_MAX_BYTES = 300 * 1024 * 1024;
/** Form checks one person can have waiting for an answer. */
export const FORM_CHECKS_WAITING_MAX = 5;

export const VIDEO_TOO_LONG = "That video is longer than 1 minute. Trim it, or film a shorter one.";
export const VIDEO_TOO_BIG = "That video file is too big (over 300 MB). Film a shorter one, or choose a lower quality in your camera's settings.";

/** What's wrong with a chosen video, or null. A phone's cameras run a little over, so a second is let go. */
export function videoProblem(v: { bytes: number; seconds?: number | null }): string | null {
  if (v.bytes > VIDEO_UPLOAD_MAX_BYTES) return VIDEO_TOO_BIG;
  if (v.seconds != null && Number.isFinite(v.seconds) && v.seconds > VIDEO_MAX_SECONDS + 1.5) return VIDEO_TOO_LONG;
  return null;
}

/** "0.3 GB" of space used. */
export const gigabytes = (bytes: number): string => `${bytes > 0 && bytes < 0.05 * 1024 ** 3 ? "under 0.1" : (bytes / 1024 ** 3).toFixed(1)} GB`;
