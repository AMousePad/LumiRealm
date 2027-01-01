declare const spindle: import('lumiverse-spindle-types').SpindleAPI;

import { probeLumiagentBridge } from '../lumiagent/bridge-permissions.js';
import { registerLumiagentPhoneline, type BridgeStatusBroadcast } from '../lumiagent/phoneline.js';
import { subscribeToMissingChanges } from '../state/settings/permissions.js';
import { errMsg } from '../util/coerce.js';
import { log } from './log.js';
import { characterStore, moduleStorage } from './stores.js';

type PhonelineMutations = NonNullable<Parameters<typeof registerLumiagentPhoneline>[5]>;

export interface BridgeDeps {
  readonly charactersAttachedTo: (moduleId: string, userId: string) => Promise<readonly string[]>;
  readonly invalidateActiveForCharacter: (characterId: string, userId: string) => void;
  readonly pushCharacterViewer: (characterId: string, context: string, userId: string) => Promise<void>;
  readonly mutations: Omit<PhonelineMutations, 'setDefaultVariablesText'>;
}

function sendBridgeStatus(user: string, status: BridgeStatusBroadcast): void {
  try {
    spindle.sendToFrontend({ type: 'notify_bridge_status', ...status }, user);
  } catch (err) {
    log.warn(`bridge_status: sendToFrontend failed userId=${user}: ${errMsg(err)}`);
  }
}

// One phone-line handler per account answers describe, system_prompt,
// check_write and the module_envelope surface for LumiAgent.
export function createBridge(deps: BridgeDeps): { readonly activate: (user: string) => void } {
  const accounts = new Set<string>();
  const pendingProbes = new Set<string>();

  // Permission changes have no caller. Probe on each account's next host callback.
  subscribeToMissingChanges(() => {
    for (const user of accounts) pendingProbes.add(user);
  });

  const register = (account: string) => registerLumiagentPhoneline(
    spindle,
    account,
    moduleStorage,
    (msg) => spindle.log.info(msg),
    async (env, userId) => {
      const attached = await deps.charactersAttachedTo(env.id, userId);
      for (const charId of attached) deps.invalidateActiveForCharacter(charId, userId);
    },
    {
      ...deps.mutations,
      setDefaultVariablesText: async (characterId, text, userId) => {
        const updated = await characterStore.update(characterId, userId, (cur) => {
          const {
            default_variables_text: _text,
            default_variables_overrides: _overrides,
            ...rest
          } = cur.user_overrides;
          return { ...cur, user_overrides: { ...rest, ...(text !== null ? { default_variables_text: text } : {}) } };
        });
        if (!updated) return { ok: false, reason: 'not a lumirealm character' };
        await deps.pushCharacterViewer(characterId, 'set_default_variables_text', userId);
        deps.invalidateActiveForCharacter(characterId, userId);
        return { ok: true };
      },
    },
    (status) => sendBridgeStatus(account, status),
  );

  return {
    activate(user) {
      if (!accounts.has(user)) {
        register(user);
        accounts.add(user);
      }
      if (pendingProbes.delete(user)) {
        void probeLumiagentBridge(spindle).then((missing) => {
          sendBridgeStatus(user, { offline: !!missing?.length, missingPermissions: missing ?? [], forCaller: 'lumiagent' });
        });
      }
    },
  };
}
