import { setupImportOverlay } from '../../src/ui/import-overlay.js';
import { mountLibrary } from '../../src/ui/library/index.js';
import type { BackendToFrontend, FrontendToBackend } from '../../src/types/messages.js';

const log = { info() {}, warn() {}, error() {}, debug() {}, trace() {} };
const sent: FrontendToBackend[] = [];
const overlay = setupImportOverlay(log, msg => { sent.push(msg); });
const panel = mountLibrary({
  root: document.querySelector<HTMLElement>('#library')!, log,
  sendToBackend: msg => { sent.push(msg); },
  onBrowseRealm() {}, onInspect() {},
  onImportStart: (label, cancel, bytes) => overlay.notifyImportStart(label, 'drawer', cancel, bytes),
  onModuleImportStart: (label, cancel, bytes) => overlay.notifyImportStart(label, 'module', cancel, bytes),
  onUploadProgress: overlay.setUploadProgress,
  onImportError: overlay.notifyImportError,
});

Object.assign(window, { fixture: {
  sent, overlay,
  push(msg: BackendToFrontend) { overlay.handleBackendMessage(msg); panel.handleBackendMessage(msg); },
  destroy() { overlay.destroy(); panel.destroy(); },
} });
