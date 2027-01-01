import 'lumiverse-spindle-types';

declare module 'lumiverse-spindle-types' {
  interface SpindleDisplayResolver {
    finalizeWithoutScripts?: boolean;
    skipFormattingHealing?: boolean;
    skipInlineCardWrapping?: boolean;
  }
  interface SpindleDisplayResolveResult { processingState?: string }
  interface SpindleDisplayScriptsArgs { processingState?: string }
}
