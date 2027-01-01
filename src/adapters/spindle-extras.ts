export type { LlmMessageDTO as LlmMessage } from 'lumiverse-spindle-types';

export interface GenerationContextShape {
  frontendSessionId?: string;
  chatId?: string;
  connectionId?: string;
  personaId?: string;
  generationType?: 'normal' | 'continue' | 'regenerate' | 'swipe' | 'impersonate';
  userId?: string;
  dryRun?: boolean;
  cancelGeneration?: boolean;
}
