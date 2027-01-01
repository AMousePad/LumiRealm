import type { BackendToFrontend, FrontendToBackend } from '../../types/messages.js';
import { newUuid } from '../../util/uuid.js';
import { currentTask, finishTask, startTask } from '../busy.js';
import { errMsg } from './upload.js';

/** Why a control is disabled while another task holds the lock, or null when it is free. */
export function lockReason(): string | null {
  const task = currentTask();
  if (!task) return null;
  return task.kind === 'import' ? `Wait for the import of "${task.label}" to finish.` : `Wait for "${task.label}" to finish.`;
}

export interface ActionRequest {
  readonly key: string;
  readonly label: string;
  message(requestId: string): FrontendToBackend;
  /** Where keyboard focus goes when the control that started the action is gone. */
  focusAfter(): HTMLElement | null;
}

export interface ModuleActions {
  isRunning(key: string): boolean;
  run(request: ActionRequest): void;
  handleBackendMessage(msg: BackendToFrontend): void;
  destroy(): void;
}

export function createModuleActions(deps: {
  sendToBackend(msg: FrontendToBackend): void;
  onStart(): void;
  onChange(): void;
  onError(message: string, detail: string): void;
}): ModuleActions {
  let pending: { id: string; request: ActionRequest; origin: Element | null } | null = null;

  function report(request: ActionRequest, detail: string): void {
    deps.onError(`${request.label} failed: ${detail}`, detail);
  }

  function finish(): void {
    if (!pending) return;
    const { id, request, origin } = pending;
    pending = null;
    finishTask(id);
    deps.onChange();
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const target = origin?.isConnected ? origin as HTMLElement : request.focusAfter();
    target?.focus({ preventScroll: true });
  }

  return {
    isRunning: key => pending?.request.key === key,
    run(request) {
      if (currentTask()) return;
      const id = newUuid();
      // Lock subscribers render synchronously and need the key for the busy label.
      pending = { id, request, origin: document.activeElement };
      if (!startTask({ id, kind: 'module', label: request.label })) { pending = null; return; }
      deps.onStart();
      try {
        deps.sendToBackend(request.message(id));
      } catch (err) {
        finish();
        report(request, errMsg(err));
      }
    },
    handleBackendMessage(msg) {
      if (msg.type !== 'operation_progress' || msg.operationId !== pending?.id) return;
      if (msg.phase !== 'done' && msg.phase !== 'error') return;
      const { request } = pending;
      finish();
      if (msg.phase === 'error') report(request, msg.error ?? msg.message);
    },
    destroy() {
      if (!pending) return;
      const { id } = pending;
      pending = null;
      finishTask(id);
    },
  };
}
