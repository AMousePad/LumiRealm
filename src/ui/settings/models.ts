import { el, group, iconButton, switchField, type Child } from '../kit/elements.js';
import { DEFAULT_SAMPLERS } from '../../state/settings/settings-store.js';
import type { FrontendToBackend } from '../../types/messages.js';
import type { FrontendLogger } from '../../log/frontend-log.js';
import { connectionPicker, textSetting, type ConnectionList } from './controls.js';
import { novelAiBlock } from './novelai.js';
import { samplerBlock } from './samplers.js';
import type { Connection, SettingsPatch, SettingsStore } from './store.js';

export interface ModelsHandle {
  readonly root: HTMLElement;
  sync(): void;
  setConnections(next: readonly Connection[], error?: string): void;
  setImageConnections(next: readonly Connection[], error?: string): void;
  destroy(): void;
}

interface ModelsDeps {
  readonly store: SettingsStore;
  readonly sendToBackend: (msg: FrontendToBackend) => void;
  readonly log: FrontendLogger;
}

const PREFILL_HINT = 'For models that reject an assistant prefill. Sends it as a user message that starts with "Begin your response with:".';

function toolGroup(title: string, hint: string, tools: HTMLElement[], ...children: Child[]): HTMLElement {
  const node = group(title, hint, ...children);
  node.querySelector('.lr-group-head')!.append(el('div', 'lr-group-tools', ...tools));
  return node;
}

function setRefreshing(button: HTMLButtonElement, refreshing: boolean): void {
  button.classList.toggle('lr-busy', refreshing);
  button.setAttribute('aria-busy', String(refreshing));
}

function receiveList(held: ConnectionList, next: readonly Connection[], error: string | undefined): ConnectionList {
  return error ? { connections: held.connections, error } : { connections: next, error: null };
}

export function mountModels({ store, sendToBackend, log }: ModelsDeps): ModelsHandle {
  let connections: ConnectionList = { connections: null, error: null };
  let imageConnections = connections;

  function save(patch: SettingsPatch): void {
    log.info(`settings: save ${JSON.stringify(patch)}`);
    store.save(patch);
  }

  type Channel = {
    readonly connection: 'auxConnectionId' | 'submodelConnectionId';
    readonly model: 'auxModelOverride' | 'submodelModelOverride';
    readonly samplers: 'auxSamplers' | 'submodelSamplers';
    readonly prefill: 'auxPrefillCompat' | 'submodelPrefillCompat';
  };

  function modelOverride(key: Channel['model'] | 'imageModelOverride') {
    return textSetting({
      label: 'Model override', placeholder: '(use connection default)', isPending: () => store.isPending(key), isRejected: () => store.isRejected(key),
      save(text) { save({ [key]: text || null }); return null; },
    });
  }

  function textModel(keys: Channel, copy: { title: string; hint: string; none: string; samplers: string; reset: string }, tools: HTMLElement[]) {
    const picker = connectionPicker({ label: 'Connection', none: copy.none, noun: 'connections', onPick: id => save({ [keys.connection]: id }) });
    const model = modelOverride(keys.model);
    const prefill = switchField('Prefill compatibility', PREFILL_HINT, false, checked => save({ [keys.prefill]: checked }));
    const samplers = samplerBlock(copy.samplers, (next, key) => {
      log.info(`settings: ${keys.samplers} ${key} changed`);
      store.save({ [keys.samplers]: next });
    });
    const reset = iconButton('undo', `Reset ${copy.title.toLowerCase()}`, () => {
      if (!confirm(copy.reset)) return;
      model.discard();
      save({ [keys.connection]: null, [keys.model]: null, [keys.samplers]: DEFAULT_SAMPLERS });
    });
    return {
      root: toolGroup(copy.title, copy.hint, [...tools, reset], picker.root, model.root, prefill.root, samplers.root),
      sync() {
        const settings = store.get();
        picker.sync(connections, settings?.[keys.connection] ?? null);
        if (!settings) return;
        model.sync(settings[keys.model] ?? '');
        prefill.input.checked = settings[keys.prefill];
        samplers.sync(settings[keys.samplers]);
      },
      destroy: picker.destroy,
    };
  }

  const refresh = iconButton('refresh', 'Refresh connections', () => {
    setRefreshing(refresh, true);
    log.info('settings: refresh connections');
    sendToBackend({ type: 'request_connections_list' });
  });
  const aux = textModel(
    { connection: 'auxConnectionId', model: 'auxModelOverride', samplers: 'auxSamplers', prefill: 'auxPrefillCompat' },
    {
      title: 'Auxiliary model', none: 'Use default connection',
      hint: 'Runs the axLLM calls a card makes for status windows and other side work.',
      samplers: 'Empty values come from the connection preset.',
      reset: 'Reset auxiliary model settings to defaults? Connection, model override, and all samplers will be cleared.',
    }, [refresh]);
  const submodel = textModel(
    { connection: 'submodelConnectionId', model: 'submodelModelOverride', samplers: 'submodelSamplers', prefill: 'submodelPrefillCompat' },
    {
      title: 'Submodel', none: 'Inherit from Aux Model',
      hint: 'Runs the submodel calls made by V2 triggers. Anything left empty falls back to the auxiliary model.',
      samplers: 'Empty values come from the auxiliary model.',
      reset: 'Reset submodel settings to defaults? Connection, model override, and all submodel samplers will be cleared (falls back to Aux Model).',
    }, []);

  const imagePicker = connectionPicker({
    label: 'Image connection', none: 'Use default image connection', noneAlways: true, noun: 'image connections',
    onPick: id => save({ imageConnectionId: id }),
  });
  const imageModel = modelOverride('imageModelOverride');
  const novelAi = novelAiBlock(
    (next, key) => { log.info(`settings: naiSettings ${key} changed`); store.save({ naiSettings: next }); },
    { isPending: () => store.isPending('naiSettings'), isRejected: () => store.isRejected('naiSettings') });
  const refreshImages = iconButton('refresh', 'Refresh image connections', () => {
    setRefreshing(refreshImages, true);
    log.info('settings: refresh image connections');
    sendToBackend({ type: 'request_image_connections_list' });
  });
  const resetImages = iconButton('undo', 'Reset image connection and model', () => {
    imageModel.discard();
    save({ imageConnectionId: null, imageModelOverride: null });
  });
  const image = toolGroup('Image generation', 'Used when a card generates images from Lua.', [refreshImages, resetImages],
    imagePicker.root, imageModel.root, novelAi.root);

  function sync(): void {
    aux.sync();
    submodel.sync();
    const settings = store.get();
    imagePicker.sync(imageConnections, settings?.imageConnectionId ?? null);
    if (!settings) return;
    imageModel.sync(settings.imageModelOverride ?? '');
    novelAi.sync(settings.naiSettings);
  }

  return {
    root: el('div', 'lr-stack',
      el('p', 'lr-muted', 'Changes save right away. Text saves on Enter or when you leave the field.'),
      el('div', 'lr-stack lr-columns', aux.root, el('div', 'lr-stack', submodel.root, image))),
    sync,
    setConnections(next, error) { connections = receiveList(connections, next, error); setRefreshing(refresh, false); sync(); },
    setImageConnections(next, error) { imageConnections = receiveList(imageConnections, next, error); setRefreshing(refreshImages, false); sync(); },
    destroy() { aux.destroy(); submodel.destroy(); imagePicker.destroy(); },
  };
}
