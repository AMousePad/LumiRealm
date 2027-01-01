import type { ViewerAssetEntry } from '../../types/messages.js';
import { button, el, iconButton } from '../kit/elements.js';
import { icon } from '../kit/icons.js';
import { mediaKind } from './asset-model.js';
import { setText } from './dom.js';

export interface RenameState {
  readonly oldName: string;
  text: string;
  /** The name sent to the backend, until a push shows the result. */
  sent: string | null;
  error: string | null;
}

export interface TileState {
  readonly selecting: boolean;
  readonly selected: boolean;
  readonly rename: RenameState | null;
}

export interface TileActions {
  onPick(extend: boolean): void;
  onRename(): void;
  onRenameInput(text: string): void;
  onRenameSave(): void;
  onRenameCancel(): void;
  onDelete(): void;
}

export interface AssetTile {
  readonly root: HTMLElement;
  update(state: TileState): void;
  focusRename(): void;
}

function preview(asset: ViewerAssetEntry): HTMLElement {
  const kind = mediaKind(asset.ext);
  const frame = el('div', 'lr-tile-media');
  frame.dataset['kind'] = kind;
  if (kind === 'image') {
    const image = el('img');
    image.loading = 'lazy';
    image.decoding = 'async';
    image.draggable = false;
    image.alt = asset.name;
    image.addEventListener('error', () => {
      const missing = icon('image');
      frame.title = 'This file could not be loaded.';
      image.replaceWith(missing);
    });
    image.src = asset.url;
    frame.append(image);
    return frame;
  }
  const player = el(kind);
  player.controls = true;
  player.preload = 'metadata';
  player.setAttribute('aria-label', asset.name);
  if (kind === 'video') player.setAttribute('playsinline', '');
  player.src = asset.url;
  if (kind === 'audio') frame.append(icon('activity'));
  frame.append(player);
  return frame;
}

export function createAssetTile(asset: ViewerAssetEntry, actions: TileActions): AssetTile {
  const check = el('input', 'lr-check lr-tile-check');
  check.type = 'checkbox';
  check.setAttribute('aria-label', `Select ${asset.name}`);
  check.addEventListener('click', event => actions.onPick(event.shiftKey));

  const open = el('a', 'lr-icon-button', icon('external'));
  open.href = asset.url;
  open.target = '_blank';
  open.rel = 'noopener noreferrer';
  open.title = `Open "${asset.name}" in a new tab${mediaKind(asset.ext) === 'image' ? '' : ' for full size playback'}`;
  open.setAttribute('aria-label', open.title);
  const rename = iconButton('edit', `Rename "${asset.name}"`, actions.onRename);
  const tools = el('div', 'lr-tile-tools', open, rename,
    iconButton('trash', `Remove "${asset.name}" from the asset list`, actions.onDelete, 'lr-icon-button-danger'));

  const name = el('span', 'lr-tile-name', asset.name);
  name.title = asset.name;
  const caption = el('div', 'lr-tile-caption', name, el('small', 'lr-muted', [asset.ext, asset.multi && 'multi'].filter(Boolean).join(' · ')));
  const card = el('div', 'lr-tile-card', preview(asset), caption, tools, check);
  const root = el('div', 'lr-tile', card);
  root.setAttribute('role', 'listitem');
  root.dataset['asset'] = asset.name;

  let editor: { root: HTMLElement; input: HTMLInputElement; save: HTMLButtonElement; note: HTMLElement } | null = null;

  function createEditor(state: RenameState): NonNullable<typeof editor> {
    const input = el('input', 'lr-input');
    input.type = 'text';
    input.value = state.text;
    input.spellcheck = false;
    input.setAttribute('aria-label', `New name for ${asset.name}`);
    input.addEventListener('input', () => actions.onRenameInput(input.value));
    const note = el('small', 'lr-tile-note');
    note.setAttribute('role', 'alert');
    const save = button('Save', actions.onRenameSave, { small: true });
    const box = el('div', 'lr-tile-rename', note, input, el('div', 'lr-actions', save, button('Cancel', actions.onRenameCancel, { small: true, variant: 'quiet' })));
    box.addEventListener('keydown', event => {
      if (event.isComposing) return;
      if (event.key === 'Enter' && event.target === input) { event.preventDefault(); if (!save.disabled) actions.onRenameSave(); }
      else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); actions.onRenameCancel(); }
    });
    return { root: box, input, save, note };
  }

  return {
    root,
    update({ selecting, selected, rename: state }) {
      root.toggleAttribute('data-selecting', selecting);
      root.toggleAttribute('data-selected', selected);
      check.hidden = !selecting;
      check.checked = selected;
      caption.hidden = tools.hidden = state !== null;
      if (!state) {
        const focused = editor?.root.contains(document.activeElement) ?? false;
        editor?.root.remove();
        editor = null;
        if (focused) rename.focus({ preventScroll: true });
        return;
      }
      if (!editor) card.append((editor = createEditor(state)).root);
      editor.input.readOnly = editor.save.disabled = state.sent !== null;
      setText(editor.save.querySelector('.lr-button-label')!, state.sent === null ? 'Save' : 'Saving');
      setText(editor.note, state.error ?? '');
      editor.note.hidden = !state.error;
      editor.input.setAttribute('aria-invalid', String(Boolean(state.error)));
    },
    focusRename() {
      editor?.input.focus();
      editor?.input.select();
    },
  };
}
