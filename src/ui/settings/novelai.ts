import { disclosure, el, rowCopy, switchField } from '../kit/elements.js';
import { DEFAULT_NAI_SETTINGS, normalizeNaiSettings, type NaiSettings } from '../../state/settings/settings-store.js';
import { parseNumber, textSetting, type TextSettingOptions } from './controls.js';

export interface NovelAiHandle {
  readonly root: HTMLElement;
  sync(settings: NaiSettings): void;
}

export function novelAiBlock(onCommit: (settings: NaiSettings, key: string) => void, state: Pick<TextSettingOptions, 'isPending' | 'isRejected'>): NovelAiHandle {
  let current = DEFAULT_NAI_SETTINGS;

  // The whole object is sent because the backend fills anything missing, such as the seed, with defaults.
  function set(key: keyof NaiSettings, value: unknown): void {
    onCommit(normalizeNaiSettings({ ...current, [key]: value }), key);
  }

  const text = (key: 'resolution' | 'sampler' | 'negativePrompt', label: string, placeholder: string, multiline = false) => ({
    key,
    field: textSetting({ label, placeholder, multiline, ...state, save(value) { set(key, value); return null; } }),
  });
  const number = (key: 'steps' | 'guidance' | 'ucPreset', label: string, hint: string, inputMode: 'numeric' | 'decimal') => ({
    key,
    field: textSetting({
      label, hint, inputMode, placeholder: String(DEFAULT_NAI_SETTINGS[key]), ...state,
      save(value) {
        const parsed = value === '' ? DEFAULT_NAI_SETTINGS[key] : parseNumber(value, inputMode === 'numeric');
        if (!Number.isFinite(parsed)) return 'Enter a number';
        set(key, parsed);
        return null;
      },
    }),
  });
  const toggle = (key: 'smea' | 'smeaDyn' | 'qualityToggle', label: string, hint: string) => ({
    key, field: switchField(label, hint, DEFAULT_NAI_SETTINGS[key], checked => set(key, checked)),
  });

  const fields = [
    text('resolution', 'Resolution', '832x1216 (Portrait)'),
    text('sampler', 'Sampler', DEFAULT_NAI_SETTINGS.sampler),
    number('steps', 'Steps', '1 to 50', 'numeric'),
    number('guidance', 'Guidance', '1 to 20', 'decimal'),
    number('ucPreset', 'UC preset', '0 to 3', 'numeric'),
    text('negativePrompt', 'Negative prompt', 'Undesired content', true),
  ];
  const toggles = [
    toggle('smea', 'SMEA', 'Specialized multiscale attention.'),
    toggle('smeaDyn', 'SMEA DYN', 'Dynamic variant of SMEA.'),
    toggle('qualityToggle', 'Quality tags', 'Adds NovelAI quality tags to the prompt.'),
  ];

  const roots = (...keys: string[]): HTMLElement[] => fields.filter(({ key }) => keys.includes(key)).map(({ field }) => field.root);

  const summary = el('span');
  const block = disclosure([rowCopy('NovelAI parameters', summary)]);
  block.body.append(el('p', 'lr-muted', 'Used when the image connection is a NovelAI one.'),
    el('div', 'lr-setting-grid', ...roots('resolution', 'sampler')), el('div', 'lr-setting-grid', ...roots('steps', 'guidance', 'ucPreset')), ...roots('negativePrompt'), ...toggles.map(({ field }) => field.root));
  return {
    root: el('div', 'lr-list', block.root),
    sync(settings) {
      current = settings;
      for (const { key, field } of fields) field.sync(String(settings[key] ?? ''));
      for (const { key, field } of toggles) field.input.checked = settings[key];
      summary.textContent = `${settings.resolution}, ${settings.sampler}, ${settings.steps} steps`;
    },
  };
}
