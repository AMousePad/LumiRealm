export interface Row<T> {
  readonly root: HTMLElement;
  update(item: T): void;
  destroy(): void;
}

/** Keyed rows that survive updates, so open state, focus and half-made selections are kept. */
export class RowList<T> {
  private readonly rows = new Map<string, Row<T>>();

  constructor(
    private readonly host: HTMLElement,
    private readonly key: (item: T) => string,
    private readonly create: (item: T) => Row<T>,
  ) {}

  /** Rows outside `visible` leave the page but keep their state until their item is gone from `items`. */
  sync(items: readonly T[], visible: readonly T[] = items): void {
    const focused = this.host.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
    const keys = new Set(items.map(this.key));
    for (const [key, row] of this.rows) {
      if (keys.has(key)) continue;
      row.destroy();
      row.root.remove();
      this.rows.delete(key);
    }
    for (const item of items) {
      const key = this.key(item);
      let row = this.rows.get(key);
      if (!row) this.rows.set(key, row = this.create(item));
      row.update(item);
    }
    const shown = new Set(visible.map(item => this.rows.get(this.key(item))!.root));
    for (const row of this.rows.values()) if (!shown.has(row.root)) row.root.remove();
    let cursor = this.host.firstElementChild;
    for (const root of shown) {
      if (root === cursor) cursor = cursor.nextElementSibling;
      else this.host.insertBefore(root, cursor);
    }
    if (focused && focused !== document.activeElement && focused.isConnected) focused.focus({ preventScroll: true });
  }

  destroy(): void {
    for (const row of this.rows.values()) row.destroy();
    this.rows.clear();
  }
}
