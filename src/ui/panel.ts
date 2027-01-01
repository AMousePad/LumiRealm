import type { BackendToFrontend, FrontendToBackend } from '../types/messages.js';
import type { FrontendLogger } from '../log/frontend-log.js';

export interface PanelDeps {
  readonly root: HTMLElement;
  readonly sendToBackend: (msg: FrontendToBackend) => void;
  readonly log: FrontendLogger;
}

export interface Panel {
  handleBackendMessage(msg: BackendToFrontend): void;
  setActiveChatId?(chatId: string | null): void;
  /** The host drops messages while its socket is down, so anything unanswered must be asked again here. */
  onReconnect?(): void;
  destroy(): void;
}

export type ImportStart = (fileName: string, onCancel?: () => boolean | void, totalBytes?: number) => boolean | void;

export interface ImportHooks {
  readonly onImportStart?: ImportStart;
  readonly onModuleImportStart?: ImportStart;
  readonly onImportError?: (message: string) => void;
  readonly onUploadProgress?: (sent: number, total: number) => void;
  readonly onImportId?: (importId: string) => void;
}
