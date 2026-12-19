// Keeps the screen on while the assistant works: a phone that locks its screen can cut the request to the
// model. Best effort: without the API, or when the browser refuses, nothing happens and nothing fails.

/** Asks for a screen wake lock and returns the function that lets the screen sleep again. Each call holds its
 * own lock, so overlapping calls cannot release or leak each other's. */
export function keepScreenAwake(): () => void {
  // Missing in older browsers and outside secure contexts, whatever the DOM types say.
  const wakeLock = navigator.wakeLock as WakeLock | undefined;
  if (!wakeLock) return () => {};
  let lock: WakeLockSentinel | null = null;
  let requesting = false;
  let finished = false;

  const request = async () => {
    if (requesting || (lock && !lock.released)) return;
    requesting = true;
    try {
      lock = await wakeLock.request("screen");
      // The work ended while the browser was still answering.
      if (finished) await lock.release();
    } catch {
      // Refused (hidden page, low battery, permissions): the screen just sleeps as usual.
    } finally {
      requesting = false;
    }
  };
  // The browser drops the lock when the page is hidden: ask again when the user comes back.
  const onVisible = () => {
    if (document.visibilityState === "visible") void request();
  };
  document.addEventListener("visibilitychange", onVisible);
  void request();

  return () => {
    finished = true;
    document.removeEventListener("visibilitychange", onVisible);
    lock?.release().catch(() => {});
  };
}
