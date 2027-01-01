declare const spindle: import('lumiverse-spindle-types').SpindleAPI;

import { PERMISSION_PURPOSE } from '../state/settings/permissions.js';
import type { BackendToFrontend } from '../types/messages.js';
import { currentImportId } from './import-scope.js';
import { log } from './log.js';

/** With a session id only that tab receives the message. */
export function send(msg: BackendToFrontend, userId: string | undefined, frontendSessionId?: string): void {
  // Refuse broadcast on undefined: operator-scoped sendToFrontend without a
  // userId fans out to every connected user, leaking a single user's reply.
  if (userId === undefined) {
    log.error(`send: refusing to broadcast type=${msg.type} (no userId)`);
    return;
  }
  const importId = msg.type === 'import_progress' ? msg.importId ?? currentImportId() : undefined;
  spindle.sendToFrontend(importId ? { ...msg, importId } : msg, userId, frontendSessionId ? { frontendSessionId } : undefined);
}

export function toastFor(
  userId: string | undefined,
  kind: 'success' | 'warning' | 'error' | 'info',
  message: string,
  options?: { title?: string; duration?: number },
): void {
  if (userId === undefined) {
    log.warn(`toastFor(broadcast): no userId for kind=${kind}, fanning out to all users`);
    spindle.toast[kind](message, options ?? {});
    return;
  }
  spindle.toast[kind](message, { ...(options ?? {}), userId });
}

type OperationPhase = 'started' | 'progress' | 'done' | 'error';

export function emitOperationProgress(
  userId: string,
  operationId: string,
  phase: OperationPhase,
  title: string,
  message: string,
  fraction: number | null,
  error?: string,
): void {
  send({
    type: 'operation_progress',
    operationId,
    phase,
    title,
    message,
    fraction,
    ...(error !== undefined ? { error } : {}),
  }, userId);
}

export function sendMissingPermissions(missing: readonly string[], userId: string): void {
  const purposes: Record<string, string> = {};
  for (const p of missing) purposes[p] = PERMISSION_PURPOSE[p] ?? p;
  spindle.sendToFrontend({ type: 'notify_missing_permissions', missing, purposes }, userId);
}
