import type { BackendToFrontend, FrontendToBackend } from '../types/messages.js';
import type { FrontendLogger } from '../log/frontend-log.js';

export interface PanelDeps {
  readonly root: HTMLElement;
  readonly sendToBackend: (msg: FrontendToBackend) => void;
  readonly log: FrontendLogger;
}

/** Panels mount once on first view, then stay alive and keep receiving messages while hidden. */
export interface Panel {
  handleBackendMessage(msg: BackendToFrontend): void;
  setActiveChatId?(chatId: string | null): void;
  /** The host drops messages while its socket is down, so anything unanswered must be asked again here. */
  onReconnect?(): void;
  destroy(): void;
}

/** Returns false when another import already holds the busy lock. */
export type ImportStart = (fileName: string, onCancel?: () => boolean | void, totalBytes?: number) => boolean | void;

export interface ImportHooks {
  readonly onImportStart?: ImportStart;
  readonly onModuleImportStart?: ImportStart;
  readonly onImportError?: (message: string) => void;
  readonly onUploadProgress?: (sent: number, total: number) => void;
  /** The id the server puts on the progress of this import. */
  readonly onImportId?: (importId: string) => void;
}
