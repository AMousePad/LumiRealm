import { getTranslateEnabled } from '../translate-toggle.js';

export interface TextSource {
  readonly original: string;
  readonly cached?: string | undefined;
  /** Asks for a translation, or null when the text has no module to cache it under. */
  readonly request: (() => Promise<string>) | null;
}

/** Shows the original or its translation, and swaps in a late translation unless the text changed meanwhile. */
export class TranslatedText {
  #source: TextSource | null = null;
  #version = 0;

  constructor(private readonly apply: (text: string) => void) {}

  set(source: TextSource): void {
    this.#source = source;
    this.refresh();
  }

  refresh(): void {
    const version = ++this.#version;
    const source = this.#source;
    if (!source) return;
    const { original, cached, request } = source;
    if (!getTranslateEnabled() || cached || !request || !original.trim()) {
      this.apply(getTranslateEnabled() && cached ? cached : original);
      return;
    }
    this.apply(original);
    void request().then(text => {
      if (version === this.#version && text && text !== original) this.apply(text);
    });
  }

  stop(): void {
    this.#version++;
  }
}
