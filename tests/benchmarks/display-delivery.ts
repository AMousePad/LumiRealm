import { createDisplayDelivery } from '../../src/state/display/display-delivery';
import { assembleRuntimeConfig } from '../../src/state/display/display-snapshot-assembly';
import { readTogglePreferences } from '../../src/state/variables/toggle-preferences';
import type { ActiveCard } from '../../src/interpreter/dispatch';

const globals = globalThis as { spindle?: unknown };
const assets = 17_693;
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

for (const padding of [0, 275, 515]) {
  const index = Object.fromEntries(Array.from({ length: assets }, (_, i) => [
    'asset_' + String(i).padStart(5, '0') + 'z'.repeat(padding),
    { imageIds: ['00000000-0000-4000-8000-' + String(i).padStart(12, '0')], ext: 'webp' },
  ]));
  const active = { chatId: 'test', ownerUserId: 'owner', lumirealm: { user_overrides: {} },
    card: { character_id: 'test-char', asset_index: index, emotion_index: {}, risuPayload: {
      triggers: [{ effect: [{ type: 'triggerlua' }] }], lua_scripts: ['-- synthetic'], at_actions: [], scriptstate_defaults: {},
    } },
  } as unknown as ActiveCard;
  for (const mode of ['unchanged', 'toggle', 'reload'] as const) {
    const run = async (before: boolean) => {
      let pref = '0', sent = 0, total = 0;
      globals.spindle = { userStorage: { getJson: async () => ({ toggle_mode: pref }) } };
      const send = (message: unknown) => { total += bytes(message); sent++; };
      const deps = { modulesByNamespaceFromCard: () => null, legacyMediaFindings: () => false, getCompiledLibraries: () => [] };
      const delivery = createDisplayDelivery({ ...deps, reactivate: async () => {}, activeCards: new Map([['test', active]]),
        debugEnabled: () => false, debug() {}, send });
      const guiReload = mode === 'reload';
      const tick = async (configVersion: number) => {
        if (!before) return delivery.push(active, 'test', 'owner', { guiReload });
        const snapshot = { ...assembleRuntimeConfig(deps, active, 'test', 'owner'), configVersion,
          togglePreferences: await readTogglePreferences('owner'), presetToggles: {} };
        send({ type: 'display_snapshot', snapshot, ...(guiReload ? { reason: 'gui-reload' } : {}) });
      };
      await tick(1);
      sent = total = 0;
      const start = performance.now();
      for (let i = 1; i <= 3; i++) {
        if (mode === 'toggle') pref = String(i % 2);
        await tick(i + 1);
      }
      return { sent, bytes: total, ms: performance.now() - start };
    };
    const samples = { before: [] as number[], after: [] as number[] };
    for (let i = -1; i < 7; i++) {
      for (const variant of i % 2 ? ['after', 'before'] as const : ['before', 'after'] as const) {
        const result = await run(variant === 'before');
        if (i < 0) continue;
        const times = samples[variant];
        times.push(result.ms);
        if (i === 6) console.log(JSON.stringify({ assets, padding, mode, variant, frames: result.sent, bytes: result.bytes,
          medianMs: +times.sort((a, b) => a - b)[3]!.toFixed(3) }));
      }
    }
  }
}
delete globals.spindle;
