import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import { DEFAULT_NAI_SETTINGS, DEFAULT_SAMPLERS } from '../../src/state/settings/settings-store.js';
import { answer, confirms, fire, mount, press, settingsWith, usePage, type Harness } from './settings-harness.js';

usePage();
afterEach(() => { setSystemTime(); });

const CONNECTIONS = [
  { id: 'connection-one', name: 'Helper', provider: 'openrouter', model: 'small', is_default: false },
  { id: 'connection-two', name: 'Main', provider: 'anthropic', model: '', is_default: true },
];
const patches = (page: Harness) => page.of('update_settings').map(msg => msg.patch);
const notice = (page: Harness) => page.root.querySelector('[role=alert]')?.textContent ?? null;

function picker(page: Harness, label: string, at = 0): HTMLButtonElement {
  const labels = [...page.root.querySelectorAll('span')].filter(node => node.textContent === label && node.id);
  return page.root.querySelector<HTMLButtonElement>(`[aria-haspopup=listbox][aria-labelledby^="${labels[at]!.id} "]`)!;
}
function options(control: HTMLElement): HTMLElement[] {
  if (control.getAttribute('aria-expanded') !== 'true') control.click();
  return [...document.getElementById(control.getAttribute('aria-controls')!)!.querySelectorAll<HTMLElement>('[role=option]')];
}

describe('loading', () => {
  test('asks for everything once on mount and shows no controls before the settings arrive', () => {
    const page = mount();
    expect(page.sent.map(msg => msg.type)).toEqual(['log_request_state', 'request_settings', 'request_connections_list', 'request_image_connections_list']);
    const models = document.getElementById('lumirealm-settings-models')!;
    expect(models.querySelector<HTMLElement>('[role=status][aria-label="Loading settings"]')!.hidden).toBe(false);
    expect(page.input('Model override').closest('[hidden]')).not.toBeNull();
    page.settings();
    expect(page.input('Model override').closest('[hidden]')).toBeNull();
  });

  test('a failed load is reported and can be retried', () => {
    const page = mount();
    page.push({ type: 'error', request: 'request_settings', message: 'storage unavailable' });
    expect(notice(page)).toContain('storage unavailable.');
    page.button('Try again').click();
    expect(page.of('request_settings')).toHaveLength(2);
    page.settings();
    expect(notice(page)).toBeNull();
  });
});

describe('connections', () => {
  test('lists, picks and clears connections, and keeps a deleted one visible', () => {
    const page = mount();
    page.settings({ auxConnectionId: 'deleted-connection' });
    expect(picker(page, 'Connection').textContent).toBe('Loading connections…');
    page.push({ type: 'connections_list_pushed', connections: CONNECTIONS });
    const aux = picker(page, 'Connection');
    expect(aux.textContent).toBe('deleted-… (deleted? unknown)');
    expect(options(aux).map(node => node.textContent)).toEqual([
      'Use default connection', 'Helperopenrouter / small', 'Main [default]anthropic', 'deleted-… (deleted? unknown)',
    ]);
    options(aux)[1]!.click();
    options(aux)[0]!.click();
    expect(patches(page)).toEqual([{ auxConnectionId: 'connection-one' }, { auxConnectionId: '' }]);
    expect(options(picker(page, 'Connection', 1))[0]!.textContent).toBe('Inherit from Aux Model');
  });

  test('a list that could not be read says why and keeps what was known', () => {
    const page = mount();
    page.settings({ auxConnectionId: 'connection-one' });
    page.push({ type: 'connections_list_pushed', connections: [], error: 'permission denied' });
    expect(page.root.querySelector('[role=alert]')!.textContent).toBe('Could not load connections: permission denied.');
    expect(picker(page, 'Connection').textContent).toBe('Could not load connections');
    page.push({ type: 'connections_list_pushed', connections: CONNECTIONS });
    expect(page.root.querySelector('[role=alert]')).toBeNull();
    const refresh = page.button('Refresh connections');
    refresh.click();
    page.push({ type: 'connections_list_pushed', connections: [], error: 'offline' });
    expect(refresh.getAttribute('aria-busy')).toBe('false');
    expect(picker(page, 'Connection').textContent).toBe('Helper');
    page.push({ type: 'image_connections_list_pushed', connections: [], error: 'no images' });
    expect(page.root.textContent).toContain('Could not load image connections: no images.');
  });

  test('an empty list says so, and refreshing keeps the old list until the reply', () => {
    const page = mount();
    page.settings();
    page.push({ type: 'connections_list_pushed', connections: [] });
    expect(options(picker(page, 'Connection'))[0]!.getAttribute('aria-disabled')).toBe('true');
    const refresh = page.button('Refresh connections');
    refresh.click();
    expect(refresh.getAttribute('aria-busy')).toBe('true');
    expect(page.of('request_connections_list')).toHaveLength(2);
    page.push({ type: 'connections_list_pushed', connections: CONNECTIONS });
    expect(refresh.getAttribute('aria-busy')).toBe('false');
  });

  test('the auxiliary summary follows the stored state in the other sections', () => {
    const page = mount();
    page.tab('Behavior');
    expect(page.root.textContent).toContain('Auxiliary connection: Loading…');
    page.push({ type: 'connections_list_pushed', connections: CONNECTIONS });
    page.settings({ auxConnectionId: 'connection-one', auxModelOverride: 'vendor/x' });
    expect(page.root.textContent).toContain('Auxiliary connection: Helper · Model: vendor/x');
  });

  test('image actions work without a submodel reset, and send once', () => {
    const page = mount();
    page.settings({ imageConnectionId: 'connection-one' });
    page.button('Refresh image connections').click();
    expect(page.of('request_image_connections_list')).toHaveLength(2);
    page.button('Reset submodel').click();
    page.button('Reset submodel').click();
    const before = patches(page).length;
    page.type(page.input('Model override', 2), 'vendor/image');
    press(page.input('Model override', 2), 'Enter');
    page.button('Reset image connection and model').click();
    expect(patches(page).slice(before)).toEqual([{ imageModelOverride: 'vendor/image' }, { imageConnectionId: null, imageModelOverride: null }]);
  });

  test('destroy leaves no picker popup behind', () => {
    const page = mount();
    page.panel.destroy();
    expect(document.body.querySelectorAll('[role=listbox]')).toHaveLength(0);
    expect(page.root.childElementCount).toBe(0);
  });
});

describe('model override', () => {
  test('saves trimmed text on Enter and on blur, and confirms once stored', () => {
    const page = mount();
    page.settings();
    const field = page.input('Model override');
    page.type(field, '  vendor/x ');
    press(field, 'Enter');
    expect(patches(page)).toEqual([{ auxModelOverride: 'vendor/x' }]);
    expect(page.root.textContent).toContain('Saving…');
    page.settings({ auxModelOverride: 'vendor/x' });
    expect(page.root.textContent).toContain('Saved');
    page.type(field, ' ');
    field.blur();
    expect(patches(page)[1]).toEqual({ auxModelOverride: null });
  });

  test('Escape restores the stored value without saving', () => {
    const page = mount();
    page.settings({ submodelModelOverride: 'vendor/x' });
    const field = page.input('Model override', 1);
    page.type(field, 'other');
    press(field, 'Escape');
    expect(field.value).toBe('vendor/x');
    expect(document.activeElement).not.toBe(field);
    expect(patches(page)).toEqual([]);
  });

  test('pushes never overwrite a draft', () => {
    const page = mount();
    page.settings();
    const field = page.input('Model override');
    page.type(field, 'half typed');
    page.settings({ legacyMediaFindings: true, auxModelOverride: 'elsewhere' });
    page.push({ type: 'connections_list_pushed', connections: CONNECTIONS });
    expect(field.value).toBe('half typed');
    expect(document.activeElement).toBe(field);
  });

  test('a save that arrived in spite of its error clears its failure once the value is confirmed', () => {
    const page = mount();
    page.settings();
    const field = page.input('Model override');
    page.type(field, ' vendor/x ');
    field.blur();
    page.push({ type: 'error', request: 'update_settings', message: 'Storage is slow' });
    expect(field.getAttribute('aria-invalid')).toBe('true');
    page.settings({ auxModelOverride: 'vendor/x' });
    expect(notice(page)).toBeNull();
    expect(field.getAttribute('aria-invalid')).toBe('false');
    expect(page.root.textContent).not.toContain('Not saved');
  });

  test('a push that arrives while the field is focused shows once it is left', () => {
    const page = mount();
    page.settings({ auxModelOverride: 'old' });
    const field = page.input('Model override');
    field.focus();
    page.settings({ auxModelOverride: 'new' });
    field.blur();
    expect(field.value).toBe('new');
    expect(patches(page)).toEqual([]);
  });

  test('a failed save is shown, keeps the text, and reverts switches', () => {
    const page = mount();
    page.settings();
    const field = page.input('Model override');
    page.type(field, 'vendor/x');
    press(field, 'Enter');
    const prefill = page.input('Prefill compatibility');
    prefill.click();
    page.push({ type: 'error', request: 'request_viewer_data', message: 'Viewer assembly failed' });
    expect(notice(page)).toBeNull();
    page.push({ type: 'error', request: 'update_settings', message: 'Storage is full.' });
    expect(notice(page)).toContain('Storage is full. Try again.');
    expect(field.value).toBe('vendor/x');
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(prefill.checked).toBe(false);
    press(field, 'Enter');
    expect(patches(page).at(-1)).toEqual({ auxModelOverride: 'vendor/x' });
    expect(notice(page)).toBeNull();
  });
});

describe('samplers', () => {
  const commit = (page: Harness, name: string, text: string): void => {
    page.type(page.input(`${name} value`), text);
    page.input(`${name} value`).blur();
  };

  test('two edits before the first reply both survive, also when an older push arrives', () => {
    const page = mount();
    page.settings();
    commit(page, 'Temperature', '0.8');
    page.settings({ legacyMediaFindings: true });
    commit(page, 'Top P', '0.95');
    expect(patches(page)).toEqual([
      { auxSamplers: { ...DEFAULT_SAMPLERS, temperature: 0.8 } },
      { auxSamplers: { ...DEFAULT_SAMPLERS, temperature: 0.8, topP: 0.95 } },
    ]);
    expect(page.root.textContent).toContain('Temperature 0.8, Top P 0.95');
    page.settings({ auxSamplers: { ...DEFAULT_SAMPLERS, temperature: 0.8 } });
    expect(page.input('Top P value').value).toBe('0.95');
    page.settings({ auxSamplers: { ...DEFAULT_SAMPLERS, temperature: 0.8, topP: 0.95 } });
    page.settings({ auxSamplers: { ...DEFAULT_SAMPLERS, topP: 0.4 } });
    expect(page.root.textContent).toContain('Top P 0.4');
    expect(page.input('Temperature value').value).toBe('');
  });

  test.each([
    ['Top P', '5', 'topP', 1], ['Top P', '0.956', 'topP', 0.96], ['Max response', '1e5', 'maxTokens', 100_000],
    ['Top K', '10.6', 'topK', 11], ['Max response', '-4', 'maxTokens', 1], ['Top K', '0', 'topK', 0],
    ['Temperature', '0,7', 'temperature', 0.7], ['Context size', '128,000', 'contextSize', 128_000],
  ] as const)('%s typed as %s commits %s=%d', (label, text, key, value) => {
    const page = mount();
    page.settings();
    commit(page, label, text);
    expect(patches(page)).toEqual([{ auxSamplers: { ...DEFAULT_SAMPLERS, [key]: value } }]);
  });

  test('invalid text is refused with a reason instead of clearing the value', () => {
    const page = mount();
    page.settings({ auxSamplers: { ...DEFAULT_SAMPLERS, temperature: 0.7 } });
    commit(page, 'Temperature', 'warm');
    expect(patches(page)).toEqual([]);
    expect(page.input('Temperature value').value).toBe('0.7');
    expect(page.root.textContent).toContain('Temperature needs a number from 0 to 2.');
  });

  test('Escape cancels, empty and Reset unset, and unset is visible', () => {
    const page = mount();
    page.settings({ auxSamplers: { ...DEFAULT_SAMPLERS, temperature: 1 } });
    const number = page.input('Temperature value');
    page.type(number, '0.3');
    press(number, 'Escape');
    expect(patches(page)).toEqual([]);
    expect(number.value).toBe('1');
    expect(page.button('Reset Temperature').hidden).toBe(false);
    expect(page.input('Temperature').getAttribute('aria-valuetext')).toBe('1');
    page.button('Reset Temperature').click();
    expect(patches(page)).toEqual([{ auxSamplers: DEFAULT_SAMPLERS }]);
    expect(page.button('Reset Temperature').hidden).toBe(true);
    expect(page.input('Temperature').getAttribute('aria-valuetext')).toBe('Not set');
    expect(number.placeholder).toBe('1');
    page.settings();
    page.settings({ auxSamplers: { ...DEFAULT_SAMPLERS, temperature: 1 } });
    commit(page, 'Temperature', '');
    expect(patches(page)[1]).toEqual({ auxSamplers: DEFAULT_SAMPLERS });
  });

  test('a drag survives pushes, saves once on release, and is dropped when cancelled', () => {
    const page = mount();
    page.settings();
    const range = page.input('Min P');
    range.value = '0.3';
    fire(range, 'input');
    page.settings({ legacyMediaFindings: true });
    expect(range.value).toBe('0.3');
    expect(page.input('Min P value').value).toBe('0.3');
    expect(patches(page)).toEqual([]);
    fire(range, 'pointercancel');
    fire(range, 'change');
    expect(range.value).toBe('0');
    expect(patches(page)).toEqual([]);
    range.value = '0.4';
    fire(range, 'input');
    fire(range, 'change');
    range.blur();
    expect(patches(page)).toEqual([{ auxSamplers: { ...DEFAULT_SAMPLERS, minP: 0.4 } }]);
  });

  test('a held arrow key saves once, on release', () => {
    const page = mount();
    page.settings();
    const range = page.input('Top K');
    for (const value of ['1', '2', '3']) {
      press(range, 'ArrowRight');
      range.value = value;
      fire(range, 'input');
      fire(range, 'change');
    }
    expect(patches(page)).toEqual([]);
    fire(range, 'keyup');
    expect(patches(page)).toEqual([{ auxSamplers: { ...DEFAULT_SAMPLERS, topK: 3 } }]);
  });
});

describe('sampler slider release', () => {
  test('releasing where the drag began ends the drag without saving', () => {
    const page = mount();
    page.settings({ auxSamplers: { ...DEFAULT_SAMPLERS, minP: 0.2 } });
    const range = page.input('Min P');
    for (const value of ['0.5', '0.2']) { range.value = value; fire(range, 'input'); }
    fire(range, 'pointerup');
    expect(patches(page)).toEqual([]);
    page.settings({ auxSamplers: { ...DEFAULT_SAMPLERS, minP: 0.9 } });
    expect(range.value).toBe('0.9');
    expect(page.input('Min P value').value).toBe('0.9');
  });
});

describe('lost connection', () => {
  test('requests lost on mount are sent again', () => {
    const page = mount();
    const first = page.sent.map(msg => msg.type).sort();
    page.sent.length = 0;
    page.panel.onReconnect!();
    expect(page.sent.map(msg => msg.type).sort()).toEqual(first);
  });

  test('unconfirmed edits are sent again and only then count as saved', () => {
    const page = mount();
    page.settings();
    const field = page.input('Model override');
    page.type(field, 'vendor/x');
    field.blur();
    page.input('Prefill compatibility').click();
    setSystemTime(new Date(Date.now() + 60_000));
    page.panel.onReconnect!();
    expect(patches(page).at(-1)).toEqual({ auxModelOverride: 'vendor/x', auxPrefillCompat: true });
    page.settings();
    expect(field.value).toBe('vendor/x');
    expect(page.root.textContent).not.toContain('Saved');
    page.settings({ auxModelOverride: 'vendor/x', auxPrefillCompat: true });
    expect(page.root.textContent).toContain('Saved');
    page.panel.onReconnect!();
    expect(patches(page)).toHaveLength(3);
  });

  test('an edit that is never confirmed is reported and keeps its text', () => {
    const page = mount();
    page.settings();
    const field = page.input('Model override');
    page.type(field, 'vendor/x');
    field.blur();
    setSystemTime(new Date(Date.now() + 60_000));
    page.settings();
    expect(field.value).toBe('vendor/x');
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(page.root.textContent).toContain('Not saved');
    expect(notice(page)).toContain('did not confirm');
  });
});

describe('resets and switches', () => {
  test('resetting the auxiliary model asks first and keeps prefill compatibility', () => {
    const page = mount();
    page.settings({ auxConnectionId: 'x', auxPrefillCompat: true });
    answer.confirm = false;
    page.button('Reset auxiliary model').click();
    expect(confirms[0]).toContain('all samplers');
    expect(patches(page)).toEqual([]);
    answer.confirm = true;
    page.button('Reset auxiliary model').click();
    expect(patches(page)).toEqual([{ auxConnectionId: null, auxModelOverride: null, auxSamplers: DEFAULT_SAMPLERS }]);
  });

  test.each([
    ['Prefill compatibility', 0, { auxPrefillCompat: true }], ['Prefill compatibility', 1, { submodelPrefillCompat: true }],
    ['Legacy media findings', 0, { legacyMediaFindings: true }], ['Skip asset thumbnails', 0, { skipAssetThumbnails: false }],
    ['Capture requests', 0, { auxDebugCaptureRequest: true }], ['Capture responses', 0, { auxDebugCaptureResponse: true }],
  ] as const)('%s (%d) saves at once', (label, at, patch) => {
    const page = mount();
    page.settings();
    page.input(label, at).click();
    expect(patches(page)).toEqual([patch]);
  });
});

describe('NovelAI parameters', () => {
  test('every save carries the stored model and seed', () => {
    const page = mount();
    const naiSettings = { ...DEFAULT_NAI_SETTINGS, model: 'nai-model', seed: 42 };
    page.settings({ naiSettings });
    page.type(page.input('Steps'), '99');
    page.input('Steps').blur();
    page.input('SMEA').click();
    expect(patches(page)).toEqual([{ naiSettings: { ...naiSettings, steps: 50 } }, { naiSettings: { ...naiSettings, steps: 50, smea: true } }]);
    expect(page.input('Steps').value).toBe('50');
  });

  test('a decimal comma is accepted', () => {
    const page = mount();
    page.settings();
    page.type(page.input('Guidance'), '6,5');
    page.input('Guidance').blur();
    expect(patches(page)).toEqual([{ naiSettings: { ...DEFAULT_NAI_SETTINGS, guidance: 6.5 } }]);
  });

  test('blank falls back to the default, and text that is not a number is refused', () => {
    const page = mount();
    page.settings({ naiSettings: { ...DEFAULT_NAI_SETTINGS, guidance: 7, negativePrompt: 'blurry' } });
    page.type(page.input('Guidance'), 'lots');
    page.input('Guidance').blur();
    expect(patches(page)).toEqual([]);
    expect(page.input('Guidance').getAttribute('aria-invalid')).toBe('true');
    page.type(page.input('Guidance'), '');
    page.input('Guidance').blur();
    page.type(page.input('Negative prompt'), ' ');
    press(page.input('Negative prompt'), 'Enter');
    expect(patches(page).at(-1)).toEqual({ naiSettings: { ...settingsWith().naiSettings } });
  });
});
