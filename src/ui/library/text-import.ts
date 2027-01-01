import type { FrontendToBackend } from '../../types/messages.js';
import type { FrontendLogger } from '../../log/frontend-log.js';
import { newUuid } from '../../util/uuid.js';
import { currentTask, finishTask, startTask } from '../busy.js';
import { sendImportText } from '../import-text-upload.js';
import { pickNativeFile } from '../native-file-picker.js';
import { lockReason } from './actions.js';
import type { SetStatus } from './import-block.js';
import { errMsg } from './upload.js';
import { visibleTimeout } from '../visible-timeout.js';

const ACCEPT = ['.json', '.lorebook', 'application/json'];
const SILENCE_MS = 120_000;

export interface TextImport {
  isRunning(): boolean;
  pick(): Promise<void>;
  /** Shows the backend's answer and frees the lock. */
  finish(text: string, ok: boolean): void;
  destroy(): void;
}

export function createTextImport(kind: 'lorebook' | 'regex', deps: {
  readonly log: FrontendLogger;
  readonly signal: AbortSignal;
  readonly sendToBackend: (msg: FrontendToBackend) => void;
  readonly setStatus: SetStatus;
  characterId(): string | null;
}): TextImport {
  const { log, setStatus } = deps;
  let taskId: string | null = null;
  let sent = false;
  let upload = new AbortController();
  let stopWaiting = (): void => {};

  function release(): void {
    stopWaiting();
    upload.abort();
    if (!taskId) return;
    const id = taskId;
    taskId = null;
    finishTask(id);
  }

  function fail(text: string): void {
    log.error(`library: ${kind} import failed: ${text}`);
    setStatus(text, 'bad');
    release();
  }

  // There is no cancel, so neither a stalled upload nor a lost reply may hold the lock for good.
  function wait(): void {
    stopWaiting();
    stopWaiting = visibleTimeout(() => fail(sent
      ? 'The server did not answer. Check whether the import arrived before you try again.'
      : 'The upload stalled, so nothing was imported. Try again.'), SILENCE_MS);
  }

  return {
    isRunning: () => taskId !== null,
    async pick() {
      if (currentTask()) return;
      let file: File | null;
      try { file = await pickNativeFile(ACCEPT, deps.signal); } catch (err) { fail(`File pick failed: ${errMsg(err)}`); return; }
      if (!file) return;
      let text: string;
      try { text = await file.text(); } catch (err) { fail(`Read failed: ${errMsg(err)}`); return; }
      if (deps.signal.aborted) return;
      const id = newUuid();
      // Lock subscribers render synchronously and read taskId for the busy label.
      const previous = taskId;
      taskId = id;
      if (!startTask({ id, kind: 'import', label: file.name })) {
        taskId = previous;
        setStatus(`Nothing was imported. ${lockReason()}`, 'bad');
        return;
      }
      log.info(`library: ${kind} import file=${file.name} chars=${text.length}`);
      setStatus(`Importing "${file.name}" (${(text.length / 1024).toFixed(1)} KB)…`);
      sent = false;
      upload = new AbortController();
      wait();
      try {
        await sendImportText(deps.sendToBackend, {
          kind, text, filename: file.name, characterId: deps.characterId(), onUploadProgress: wait, signal: upload.signal,
        });
      } catch (err) {
        if (taskId === id) fail(`Upload failed: ${errMsg(err)}`);
        return;
      }
      if (taskId !== id) return;
      sent = true;
      wait();
    },
    finish(text, ok) {
      // Results carry no id. One that arrives before the text was sent belongs to another tab.
      if (taskId && !sent) return;
      setStatus(text, ok ? 'good' : 'bad');
      release();
    },
    destroy: release,
  };
}
