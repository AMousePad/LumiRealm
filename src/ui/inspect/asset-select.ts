const HOLD_MS = 450;
const HOLD_SLOP_PX = 10;
const INTERACTIVE = 'video,audio,a,input,button';

export interface TileGestureHandlers {
  selecting(): boolean;
  onPick(name: string, extend: boolean): void;
  onHold(name: string): void;
}

/** Clicks and touch holds on tiles, listened for once on the element that contains them. Returns an unsubscribe. */
export function listenForTileGestures(host: HTMLElement, handlers: TileGestureHandlers): () => void {
  let hold: { timer: ReturnType<typeof setTimeout>; x: number; y: number } | null = null;
  let swallowClick = false;

  const nameAt = (event: Event): string | null => {
    const target = event.target as Element;
    if (target.closest(INTERACTIVE)) return null;
    return target.closest<HTMLElement>('[data-asset]')?.dataset['asset'] ?? null;
  };
  const cancel = (): void => {
    if (hold) clearTimeout(hold.timer);
    hold = null;
  };
  const onDown = (event: PointerEvent): void => {
    swallowClick = false;
    cancel();
    const name = event.pointerType === 'touch' ? nameAt(event) : null;
    if (name === null) return;
    hold = {
      x: event.clientX, y: event.clientY,
      timer: setTimeout(() => {
        hold = null;
        swallowClick = true;
        navigator.vibrate?.(15);
        handlers.onHold(name);
      }, HOLD_MS),
    };
  };
  const onMove = (event: PointerEvent): void => {
    if (hold && (Math.abs(event.clientX - hold.x) > HOLD_SLOP_PX || Math.abs(event.clientY - hold.y) > HOLD_SLOP_PX)) cancel();
  };
  const onClick = (event: MouseEvent): void => {
    if (swallowClick) { swallowClick = false; return; }
    const name = nameAt(event);
    if (name !== null && handlers.selecting()) handlers.onPick(name, event.shiftKey);
  };
  const onMenu = (event: Event): void => { if ((event.target as Element).closest('[data-asset]')) event.preventDefault(); };

  const listeners: [string, EventListener][] = [
    ['pointerdown', onDown as EventListener], ['pointermove', onMove as EventListener],
    ['pointerup', cancel], ['pointercancel', cancel], ['pointerleave', cancel],
    ['click', onClick as EventListener], ['contextmenu', onMenu],
  ];
  for (const [type, listener] of listeners) host.addEventListener(type, listener);
  return () => {
    cancel();
    for (const [type, listener] of listeners) host.removeEventListener(type, listener);
  };
}
