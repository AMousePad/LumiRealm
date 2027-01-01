import { currentTask, subscribeTask } from '../busy.js';

export type Job = 'orphan-scan' | 'orphan-delete' | 'repair-scan' | 'repair-apply';

/** Maintenance jobs exclude each other and wait for imports, module actions and repairs. */
export interface Activity {
  set(job: Job, running: boolean): void;
  running(job: Job): boolean;
  blocked(): boolean;
  subscribe(listener: () => void): void;
  destroy(): void;
}

export function createActivity(): Activity {
  const jobs = new Set<Job>();
  const listeners: (() => void)[] = [];
  const notify = (): void => { for (const listener of listeners) listener(); };
  const unsubscribe = subscribeTask(notify);
  return {
    set(job, running) {
      if (jobs.has(job) === running) return;
      if (running) jobs.add(job);
      else jobs.delete(job);
      notify();
    },
    running: job => jobs.has(job),
    blocked: () => jobs.size > 0 || currentTask() !== null,
    subscribe(listener) { listeners.push(listener); },
    destroy() { unsubscribe(); listeners.length = 0; },
  };
}
