import type { VariableScopes } from '../../types/messages.js';
import type { FrontendLogger } from '../../log/frontend-log.js';
import { el, emptyState, iconButton, searchField, segments, skeleton } from '../kit/elements.js';
import { createAddVariable } from './add-variable.js';
import { keepFocus, place } from './dom.js';
import { CONFIRM_MS, Edits } from './edits.js';
import { describeUnsaved, NO_ANSWER, type Failure } from './failure.js';
import { createReadonlyScope } from './readonly-scope.js';
import { createVariableRow, isLuaKey, LUA_RULE, type VariableRow } from './variable-row.js';

const FILTER_DELAY_MS = 60;
const COPIED_MS = 1200;

/** Field order is the order in the copied JSON. */
export interface Snapshot {
  readonly chatId: string;
  readonly seq: number;
  readonly scopes: VariableScopes;
  readonly defaults: Readonly<Record<string, string>>;
  readonly defaultsCardSide: Readonly<Record<string, string>>;
  readonly characterId: string | null;
  readonly ts: number;
}

export interface VariablesDeps {
  readonly set: (key: string, value: string) => void;
  readonly remove: (key: string) => void;
  readonly refresh: () => void;
  readonly onFailure: (failure: Failure) => void;
  readonly log: FrontendLogger;
}

export interface VariablesView {
  readonly root: HTMLElement;
  setSnapshot(snapshot: Snapshot | null): void;
  reset(): void;
  /** Returns whether the message was about a write or delete made here in this chat. */
  handleError(message: string): boolean;
  /** Call when the answer to a refresh will not come. */
  stopRefreshing(): void;
  resend(): void;
  destroy(): void;
}

type Scope = 'local' | 'lumiverse';

export function createVariablesView(deps: VariablesDeps): VariablesView {
  let snapshot: Snapshot | null = null;
  let scope: Scope = 'local';
  let term = '';
  let filterTimer: ReturnType<typeof setTimeout> | undefined;
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;
  let cause = NO_ANSWER;
  const deleting = new Map<string, ReturnType<typeof setTimeout>>();
  const rows = new Map<string, VariableRow>();
  const edits = new Edits({
    read: key => snapshot?.scopes.local[key],
    send: (key, value) => { stopDeleting(key); deps.set(key, value); },
    onUnconfirmed: key => showUnsaved(key, NO_ANSWER),
    keepsText: key => snapshot?.scopes.local[key] !== undefined,
  });

  const search = searchField('Filter by name or value', value => {
    clearTimeout(filterTimer);
    filterTimer = setTimeout(() => { term = value.trim(); render(); }, FILTER_DELAY_MS);
  });
  search.input.spellcheck = false;
  const refresh = iconButton('refresh', 'Refresh variables', () => {
    refresh.classList.add('lr-busy');
    said.textContent = 'Refreshing';
    deps.refresh();
  });
  const copy = iconButton('copy', 'Copy all as JSON', () => { void copyJson(); });
  const scopes = segments<Scope>('pills', 'Variable scope', [
    { id: 'local', label: 'Local', title: 'Variables of this chat.' },
    { id: 'lumiverse', label: 'Lumiverse', title: 'Variables Lumiverse itself keeps. Read-only.' },
  ], id => { scope = id; render(); });
  const add = createAddVariable(
    name => snapshot?.scopes.local[name] !== undefined,
    (name, value) => edits.write(name, value),
    () => render());

  const list = el('div', 'lr-list');
  const luaNote = el('p', 'lr-muted', LUA_RULE);
  const empty = emptyState('variable', 'No variables yet', 'The character sets them as you chat. You can also add one yourself.');
  const noMatch = el('p', 'lr-muted lr-var-none');
  noMatch.setAttribute('role', 'status');
  const local = el('div', 'lr-stack lr-stack-tight', add.form, luaNote, list, empty, noMatch);
  const globalScope = createReadonlyScope('Global');
  const chatScope = createReadonlyScope('Chat');
  const bothEmpty = el('p', 'lr-muted', 'Lumiverse keeps no variables for this chat.');
  const lumiverse = el('div', 'lr-stack',
    el('p', 'lr-muted', 'Read-only. Risu cards do not use these, but saved toggle choices are kept here as toggle_ entries.'),
    bothEmpty, globalScope.root, chatScope.root);

  const loading = skeleton(5, 'Loading variables');
  const updated = el('span');
  const said = el('span');
  said.setAttribute('role', 'status');
  const status = el('p', 'lr-muted lr-var-status', updated, said);
  const bar = el('div', 'lr-var-bar', scopes.root, add.opener);
  const body = el('div', 'lr-stack', bar, loading, local, lumiverse, status);
  const root = el('div', 'lr-stack', el('div', 'lr-toolbar lr-var-toolbar', search.root, refresh, copy), body);

  const matches = (key: string, value: string | null): boolean => {
    const needle = term.toLocaleLowerCase();
    return !needle || key.toLocaleLowerCase().includes(needle) || (value ?? '').toLocaleLowerCase().includes(needle);
  };

  function stopRefreshing(): void {
    if (!refresh.classList.contains('lr-busy')) return;
    refresh.classList.remove('lr-busy');
    said.textContent = '';
  }

  function stopDeleting(key: string): void {
    clearTimeout(deleting.get(key));
    deleting.delete(key);
    rows.get(key)?.cancelDelete();
  }

  function remove(key: string): void {
    clearTimeout(deleting.get(key));
    deleting.set(key, setTimeout(() => showUndeleted(key, NO_ANSWER), CONFIRM_MS));
    deps.remove(key);
  }

  function showUndeleted(key: string, reason: string): void {
    stopDeleting(key);
    deps.onFailure({
      title: `"${key}" was ${reason === NO_ANSWER ? 'not confirmed as deleted' : 'not deleted'}`,
      body: `${reason} If it is still listed, delete it again.`,
      resolved: () => snapshot?.scopes.local[key] === undefined,
    });
  }

  function reportUnsaved(): void {
    deps.onFailure(describeUnsaved(edits, cause, key => key, key =>
      snapshot?.scopes.local[key] !== undefined || add.holds(key, edits.failedValue(key)!) ? 'field' : 'lost'));
  }

  function showUnsaved(key: string, reason: string): void {
    cause = reason;
    if (snapshot?.scopes.local[key] === undefined) add.restore(key, edits.failedValue(key)!);
    render();
    reportUnsaved();
  }

  function renderLocal(values: VariableScopes['local']): void {
    const shown = Object.keys(values).sort((a, b) => a.localeCompare(b))
      .filter(key => matches(key, values[key]!) || edits.hasFailed(key) || rows.get(key)?.node.contains(document.activeElement));
    let successor: VariableRow | undefined;
    let lostText = false;
    for (const [key, row] of rows) {
      if (values[key] !== undefined) continue;
      // A disabled delete button gives up focus to the body.
      if (deleting.has(key) && (row.node.contains(document.activeElement) || document.activeElement === document.body)) {
        successor = rows.get(shown.find(other => other.localeCompare(key) > 0) ?? shown.at(-1) ?? '');
      }
      if (edits.hasFailed(key)) lostText = true;
      else edits.revert(key);
      stopDeleting(key);
      rows.delete(key);
    }
    edits.paused = true;
    try {
      keepFocus(list, () => place(list, shown.map(key => {
        const row = rows.get(key) ?? createVariableRow(key, edits, () => {
          edits.revert(key);
          remove(key);
        });
        rows.set(key, row);
        row.sync(values[key]!);
        return row.node;
      })));
    } finally { edits.paused = false; }
    successor?.focusDelete();
    const nothing = shown.length === 0;
    list.hidden = nothing;
    luaNote.hidden = !shown.some(isLuaKey);
    empty.hidden = !nothing || term !== '' || add.isOpen();
    noMatch.hidden = !nothing || term === '' || add.isOpen();
    noMatch.textContent = noMatch.hidden ? '' : `No matches for "${term}".`;
    if (lostText) reportUnsaved();
  }

  function render(): void {
    scopes.select(scope);
    loading.hidden = snapshot !== null;
    status.hidden = snapshot === null;
    copy.disabled = snapshot === null;
    local.hidden = snapshot === null || scope !== 'local';
    lumiverse.hidden = snapshot === null || scope !== 'lumiverse';
    add.opener.hidden = snapshot === null || scope !== 'local' || add.isOpen();
    scopes.setCount('local', snapshot ? Object.keys(snapshot.scopes.local).length : null);
    scopes.setCount('lumiverse', snapshot ? Object.keys(snapshot.scopes.global).length + Object.keys(snapshot.scopes.chat).length : null);
    if (!snapshot) return;
    renderLocal(snapshot.scopes.local);
    const total = globalScope.render(snapshot.scopes.global, matches, term !== '') + chatScope.render(snapshot.scopes.chat, matches, term !== '');
    bothEmpty.hidden = total > 0 || term !== '';
    globalScope.root.hidden = chatScope.root.hidden = !bothEmpty.hidden;
    updated.textContent = `Updated ${new Date(snapshot.ts).toTimeString().slice(0, 8)}`;
    updated.title = `Chat ${snapshot.chatId}, update ${snapshot.seq}`;
  }

  async function copyJson(): Promise<void> {
    if (!snapshot) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(snapshot, null, 2));
    } catch (err) {
      deps.log.warn('variables: copy failed', err);
      deps.onFailure({
        title: 'Could not copy the variables',
        body: 'The browser blocked the clipboard. It needs a secure (https) page and permission to copy.',
        resolved: () => false,
      });
      return;
    }
    said.textContent = 'Copied as JSON';
    clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => { said.textContent = ''; }, COPIED_MS);
  }

  render();

  return {
    root,
    setSnapshot(next) {
      snapshot = next;
      if (next) stopRefreshing();
      for (const [key, value] of edits.settle()) if (add.holds(key, value)) add.reset();
      render();
    },
    reset() {
      snapshot = null;
      edits.clear();
      for (const key of [...deleting.keys()]) stopDeleting(key);
      rows.clear();
      add.reset();
      list.replaceChildren();
      stopRefreshing();
      render();
    },
    handleError(message) {
      // Names may contain the separator, so the longest match is the right one.
      const about = (verb: string, keys: Iterable<string>): string | undefined => [...keys]
        .filter(key => message.startsWith(`${verb} ${key}: `)).sort((a, b) => b.length - a.length)[0];
      const set = about('Set', edits.sentKeys());
      const removed = set === undefined ? about('Delete', deleting.keys()) : undefined;
      if (set !== undefined) {
        edits.fail(set);
        showUnsaved(set, `${message.slice(`Set ${set}: `.length)}.`);
      } else if (removed !== undefined) {
        showUndeleted(removed, `${message.slice(`Delete ${removed}: `.length)}.`);
      }
      return set !== undefined || removed !== undefined;
    },
    stopRefreshing,
    resend() {
      edits.resend();
      for (const key of [...deleting.keys()]) remove(key);
    },
    destroy() {
      clearTimeout(filterTimer);
      clearTimeout(copiedTimer);
      for (const timer of deleting.values()) clearTimeout(timer);
      edits.clear();
      root.remove();
    },
  };
}
