/** Counts only while the page is visible, because background tabs throttle timers. Returns the cancel function. */
export function visibleTimeout(callback: () => void, ms: number): () => void {
  let remaining = ms;
  let startedAt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function cancel(): void {
    clearTimeout(timer);
    timer = undefined;
    document.removeEventListener('visibilitychange', sync);
  }
  function sync(): void {
    if (document.visibilityState === 'hidden') {
      if (timer === undefined) return;
      clearTimeout(timer);
      timer = undefined;
      remaining -= Date.now() - startedAt;
    } else if (timer === undefined) {
      startedAt = Date.now();
      timer = setTimeout(() => { cancel(); callback(); }, Math.max(0, remaining));
    }
  }

  document.addEventListener('visibilitychange', sync);
  sync();
  return cancel;
}
