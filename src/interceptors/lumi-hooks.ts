import { registerContextHandler } from './context-handler.js';
import type { CreateLumiInterceptorsDeps } from './deps.js';
import { registerInterceptor } from './generation.js';
import { registerMacroInterceptor } from './macro.js';
import { registerMessageContentProcessor } from './message-content.js';
import { registerWorldInfoInterceptor } from './world-info.js';

export type { CreateLumiInterceptorsDeps } from './deps.js';

export function createLumiInterceptors(deps: CreateLumiInterceptorsDeps): { readonly registerAll: () => void } {
  return {
    registerAll(): void {
      registerMacroInterceptor(deps);
      registerMessageContentProcessor(deps);
      registerInterceptor(deps);
      registerWorldInfoInterceptor(deps);
      registerContextHandler(deps);
    },
  };
}
