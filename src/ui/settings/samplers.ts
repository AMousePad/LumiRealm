import { disclosure, el, iconButton, rowCopy } from '../kit/elements.js';
import { parseNumber } from './controls.js';
import { SAMPLER_KEYS, type AuxSamplerOverrides } from '../../state/settings/settings-store.js';

type SamplerKey = keyof AuxSamplerOverrides;

interface SamplerSpec {
  readonly label: string;
  readonly int: boolean;
  readonly min: number;
  readonly max: number;
  /** Shown while unset. Never sent. */
  readonly hint: number;
}

const SPECS: Readonly<Record<SamplerKey, SamplerSpec>> = {
  temperature: { label: 'Temperature', int: false, min: 0, max: 2, hint: 1 },
  maxTokens: { label: 'Max response', int: true, min: 1, max: 128_000, hint: 16_384 },
  contextSize: { label: 'Context size', int: true, min: 1, max: 2_000_000, hint: 128_000 },
  topP: { label: 'Top P', int: false, min: 0, max: 1, hint: 0.95 },
  minP: { label: 'Min P', int: false, min: 0, max: 1, hint: 0 },
  topK: { label: 'Top K', int: true, min: 0, max: 500, hint: 0 },
  frequencyPenalty: { label: 'Frequency penalty', int: false, min: 0, max: 2, hint: 0 },
  presencePenalty: { label: 'Presence penalty', int: false, min: 0, max: 2, hint: 0 },
  repetitionPenalty: { label: 'Repetition penalty', int: false, min: 0, max: 2, hint: 0 },
};

function snap(spec: SamplerSpec, value: number): number {
  const clamped = Math.min(spec.max, Math.max(spec.min, value));
  return spec.int ? Math.round(clamped) : Math.round(clamped * 100) / 100;
}

interface SamplerRow {
  readonly root: HTMLDivElement;
  sync(value: number | null): void;
}

function samplerRow(spec: SamplerSpec, commit: (value: number | null) => void, report: (problem: string) => void): SamplerRow {
  const range = el('input', 'lr-range');
  range.type = 'range';
  range.min = String(spec.min);
  range.max = String(spec.max);
  range.step = spec.int ? '1' : '0.01';
  range.setAttribute('aria-label', spec.label);
  const number = el('input', 'lr-input');
  number.inputMode = spec.int ? 'numeric' : 'decimal';
  number.autocomplete = 'off';
  number.placeholder = String(spec.hint);
  number.setAttribute('aria-label', `${spec.label} value`);
  const reset = iconButton('undo', `Reset ${spec.label}`, () => { commit(null); number.focus(); });
  const root = el('div', 'lr-sampler', el('span', 'lr-field-label', spec.label), range, number, reset);

  let stored: number | null = null;
  let moving = false;
  let keys = false;
  let typing = false;
  const storedText = (): string => stored === null ? '' : String(stored);

  function paint(): void {
    const unset = stored === null && !moving;
    if (!moving) range.value = String(stored ?? spec.hint);
    if (!typing) number.value = moving ? range.value : storedText();
    range.style.setProperty('--fill', `${(Number(range.value) - spec.min) / (spec.max - spec.min) * 100}%`);
    range.setAttribute('aria-valuetext', unset ? 'Not set' : range.value);
    root.toggleAttribute('data-unset', unset);
    reset.hidden = stored === null;
  }

  function finishMove(): void {
    if (!moving) return;
    moving = false;
    const value = snap(spec, Number(range.value));
    if (value === stored) paint();
    else commit(value);
  }

  range.addEventListener('input', () => { moving = true; typing = false; paint(); });
  // A held arrow key fires a change per step, so keyboard moves are saved once the key is released.
  range.addEventListener('change', () => { if (!keys) finishMove(); });
  range.addEventListener('keydown', () => { keys = true; });
  range.addEventListener('pointerdown', event => { keys = false; range.setPointerCapture?.(event.pointerId); });
  // Releasing where the drag began fires no change event.
  for (const type of ['keyup', 'blur', 'pointerup']) range.addEventListener(type, () => { keys = false; finishMove(); });
  range.addEventListener('pointercancel', () => { moving = false; paint(); });

  number.addEventListener('input', () => { typing = true; report(''); });
  number.addEventListener('blur', () => {
    if (!typing) return;
    typing = false;
    const text = number.value.trim();
    const value = text === '' ? null : parseNumber(text, spec.int);
    if (value !== null && !Number.isFinite(value)) {
      report(`${spec.label} needs a number from ${spec.min} to ${spec.max}. Kept the previous value.`);
    } else {
      const next = value === null ? null : snap(spec, value);
      if (next !== stored) { commit(next); return; }
    }
    paint();
  });
  number.addEventListener('keydown', event => {
    if (event.key !== 'Enter' && event.key !== 'Escape') return;
    event.preventDefault();
    if (event.key === 'Escape') {
      event.stopPropagation();
      typing = false;
      paint();
    }
    number.blur();
  });

  paint();
  return { root, sync(value) { stored = value; paint(); } };
}

export interface SamplersHandle {
  readonly root: HTMLElement;
  sync(samplers: AuxSamplerOverrides): void;
}

/** `onCommit` always gets all nine values, because the backend replaces the whole set. */
export function samplerBlock(hint: string, onCommit: (samplers: AuxSamplerOverrides, key: string) => void): SamplersHandle {
  let current: AuxSamplerOverrides | null = null;
  const summary = el('span');
  const problem = el('p', 'lr-save-failed');
  problem.setAttribute('role', 'status');
  const block = disclosure([rowCopy('Samplers', summary)]);
  const rows = SAMPLER_KEYS.map(key => ({
    key,
    row: samplerRow(SPECS[key], value => {
      if (!current) return;
      problem.textContent = '';
      onCommit({ ...current, [key]: value }, key);
    }, text => { problem.textContent = text; }),
  }));
  block.body.append(el('p', 'lr-muted', hint), el('div', 'lr-samplers', ...rows.map(({ row }) => row.root)), problem);
  return {
    root: el('div', 'lr-list', block.root),
    sync(samplers) {
      current = samplers;
      for (const { key, row } of rows) row.sync(samplers[key]);
      const set = SAMPLER_KEYS.filter(key => samplers[key] !== null);
      summary.textContent = set.length ? set.map(key => `${SPECS[key].label} ${samplers[key]}`).join(', ') : 'Inherits everything';
    },
  };
}
