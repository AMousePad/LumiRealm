import type { BackendToFrontend, FrontendToBackend } from '../../types/messages.js';
import type { FrontendLogger } from '../../log/frontend-log.js';
import { currentTask } from '../busy.js';
import { pickNativeFile } from '../native-file-picker.js';
import type { ImportHooks, ImportStart } from '../panel.js';
import { lockReason } from './actions.js';
import type { SetStatus } from './import-block.js';
import { errMsg, forgetResume, startUpload, uploadIdFromUrl, type UploadJob } from './upload.js';
import { visibleTimeout } from '../visible-timeout.js';

export interface UploadFlowDeps {
  readonly log: FrontendLogger;
  readonly signal: AbortSignal;
  readonly sendToBackend: (msg: FrontendToBackend) => void;
  readonly hooks: Pick<ImportHooks, 'onImportError' | 'onUploadProgress' | 'onImportId'>;
  readonly onImportStart: ImportStart | undefined;
  readonly setStatus: SetStatus;
  onChange(): void;
}

export interface UploadFlowKind {
  readonly name: string;
  readonly accept: readonly string[];
  /** The backend can stop this kind of import after the upload has finished. */
  readonly serverCancel: boolean;
  metadata?(file: File): Record<string, string>;
  request(uploadId: string, fileName: string): FrontendToBackend;
  /** What to do when the server stays silent after the upload. */
  readonly silence: { readonly ms: number; readonly message: string };
}

export interface UploadFlow {
  isRunning(): boolean;
  pick(): Promise<void>;
  handleBackendMessage(msg: BackendToFrontend): void;
  /** Call when the shared lock changes. */
  onLockChange(): void;
  destroy(): void;
}

type Phase =
  | { readonly name: 'idle' }
  | { readonly name: 'uploading'; readonly job: UploadJob }
  | { readonly name: 'server'; readonly uploadId: string }
  | { readonly name: 'cancelling' }
  /** The user stopped waiting. A late answer is still shown. */
  | { readonly name: 'abandoned' };

const IDLE: Phase = { name: 'idle' };

/** One file import: pick, resumable upload, then the backend's own progress. */
export function createUploadFlow(kind: UploadFlowKind, deps: UploadFlowDeps): UploadFlow {
  const { log, setStatus } = deps;
  let phase: Phase = IDLE;
  let starting = false;
  let importId: string | null = null;
  let stopWaiting = (): void => {};

  function enter(next: Phase): void {
    phase = next;
    deps.onChange();
  }

  function waitForServer(): void {
    const { silence } = kind;
    stopWaiting();
    stopWaiting = visibleTimeout(() => {
      log.warn(`library: no answer from the server for the ${kind.name} import after ${silence.ms} ms`);
      setStatus(silence.message, 'bad');
    }, silence.ms);
  }

  function fail(message: string): void {
    log.error(`library: ${kind.name} upload failed: ${message}`);
    setStatus(message, 'bad');
    enter(IDLE);
    deps.hooks.onImportError?.(message);
  }

  const resting = (): boolean => phase.name === 'idle' || phase.name === 'abandoned';

  async function forget(url: string): Promise<void> {
    try {
      await forgetResume(url);
    } catch (err) {
      log.warn('library: could not clear the saved upload', err);
    }
  }

  function identify(uploadId: string): void {
    importId = uploadId;
    deps.hooks.onImportId?.(uploadId);
  }

  async function discard(url: string): Promise<void> {
    const uploadId = uploadIdFromUrl(url);
    identify(uploadId);
    await forget(url);
    deps.sendToBackend({ type: 'cancel_module_import', uploadId, stagedUpload: true });
  }

  /** Returns true when the backend still has to confirm the cancel. */
  function cancel(): boolean | void {
    log.info(`library: cancel ${kind.name} import phase=${phase.name}`);
    if (phase.name === 'uploading') {
      const url = phase.job.stop();
      if (!kind.serverCancel || !uploadIdFromUrl(url)) {
        if (url) void forget(url);
        setStatus('Import cancelled.');
        enter(IDLE);
        return;
      }
      setStatus('Cancelling…');
      enter({ name: 'cancelling' });
      void discard(url!);
      return true;
    }
    if (phase.name === 'server' && kind.serverCancel) {
      deps.sendToBackend({ type: 'cancel_module_import', uploadId: phase.uploadId });
      setStatus('Cancelling…');
      enter({ name: 'cancelling' });
      return true;
    }
  }

  function begin(file: File): void {
    log.info(`library: ${kind.name} upload start file=${file.name} bytes=${file.size}`);
    starting = true;
    importId = null;
    const accepted = deps.onImportStart?.(file.name, cancel, file.size);
    starting = false;
    if (accepted === false) {
      setStatus(`Nothing was imported. ${lockReason() ?? 'Another task is running.'}`, 'bad');
      deps.onChange();
      return;
    }
    setStatus(`Uploading ${file.name}…`);
    const job = startUpload(file, kind.metadata?.(file) ?? {}, {
      onProgress(sent, total) {
        setStatus(`Uploading ${file.name}… (${Math.floor(sent / total * 100)}%)`, 'progress');
        deps.hooks.onUploadProgress?.(sent, total);
      },
      onDone(uploadId) {
        log.info(`library: ${kind.name} upload done uploadId=${uploadId}`);
        setStatus('Processing on server…');
        identify(uploadId);
        enter({ name: 'server', uploadId });
        deps.sendToBackend(kind.request(uploadId, file.name));
        waitForServer();
      },
      onFail: fail,
    }, log);
    enter({ name: 'uploading', job });
  }

  return {
    isRunning: () => starting || !resting(),
    async pick() {
      if (!resting() || currentTask()) return;
      let file: File | null;
      try {
        file = await pickNativeFile(kind.accept, deps.signal);
      } catch (err) {
        log.error(`library: ${kind.name} file picker failed`, err);
        setStatus(`File pick failed: ${errMsg(err)}`, 'bad');
        return;
      }
      if (file && resting()) begin(file);
    },
    handleBackendMessage(msg) {
      // The server cannot know a file that is still being sent, so that would be an import from another tab.
      if (msg.type !== 'import_progress' || phase.name === 'idle' || phase.name === 'uploading') return;
      if (importId && msg.importId && msg.importId !== importId) return;
      stopWaiting();
      if (msg.phase === 'done') setStatus(msg.cancelled ? 'Import cancelled.' : msg.message, msg.cancelled ? 'neutral' : 'good');
      else if (msg.phase === 'error') setStatus(msg.error || msg.message || 'Import failed', 'bad');
      else {
        if (phase.name !== 'server') return;
        setStatus(msg.message);
        waitForServer();
        return;
      }
      enter(IDLE);
    },
    onLockChange() {
      const waiting = phase;
      if ((waiting.name !== 'server' && waiting.name !== 'cancelling') || currentTask()?.id === 'import') return;
      // The progress window frees the lock just before this flow sees the same final message.
      queueMicrotask(() => {
        if (phase !== waiting) return;
        stopWaiting();
        setStatus('Stopped waiting for the server. The import may still finish.');
        enter({ name: 'abandoned' });
      });
    },
    destroy() {
      stopWaiting();
      if (phase.name === 'uploading') phase.job.stop();
      phase = IDLE;
    },
  };
}
