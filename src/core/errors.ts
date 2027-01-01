export class TranslationError extends Error {
  readonly kind: string;
  readonly breadcrumb: readonly string[];
  override readonly cause?: unknown;

  constructor(kind: string, message: string, opts: { breadcrumb?: readonly string[]; cause?: unknown } = {}) {
    super(message);
    this.name = "TranslationError";
    this.kind = kind;
    this.breadcrumb = opts.breadcrumb ?? [];
    if (opts.cause !== undefined) this.cause = opts.cause;
  }

  at(...segments: string[]): TranslationError {
    return new TranslationError(this.kind, this.message, {
      breadcrumb: [...segments, ...this.breadcrumb],
      cause: this.cause,
    });
  }
}

export class RisuCompatUnsupportedError extends Error {
  override readonly name = 'RisuCompatUnsupportedError';
  constructor(
    readonly feature: string,
    readonly reason: string,
  ) {
    super(`risu-compat: ${feature} is unsupported (${reason})`);
  }
}

export class FrontendLuaUnavailableError extends Error {
  constructor(message: string) { super(message); this.name = 'FrontendLuaUnavailableError'; }
}
