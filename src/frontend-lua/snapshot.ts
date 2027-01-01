import type { RuntimeConfig } from './state-contract.js';
import type { DisplaySnapshot } from '../display/snapshot.js';
import type { FrontendRuntimeState } from './state.js';
import { buildDisplayChatState } from '../state/display/display-snapshot-assembly.js';
import { buildRisuChatView } from '../interpreter/risu-chat-view.js';
import { toRisuFirstMessageIndex } from '../interpreter/greeting-index.js';
import { imageUrlFromId } from '../interpreter/image-cache.js';
import { lumiEntryToRisuLore } from '../state/lorebook/lorebook-fetch.js';
import { sortLorebookEntriesBySourceOrder, moduleLorebookSources } from '../interpreter/runtime/lorebook.js';
import { ONBOARDING_DONE_KEY } from '../core/onboarding.js';
import { LOCAL_LORE_KEY, readLocalLore } from '../interpreter/runtime/local-lore.js';

export function runtimeDisplaySnapshot({ moduleLorebooks, cardVersion: _card, togglePreferences: _preferences, presetToggles: _preset, pinnedToggles: _pinned, ...config }: RuntimeConfig, state: FrontendRuntimeState): DisplaySnapshot {
  const character = state.character();
  const persona = state.persona();
  const messagesHost = state.hostMessages();
  const view = buildRisuChatView({ messages: messagesHost });
  const note = state.metadata('authors_note');
  const lore = sortLorebookEntriesBySourceOrder(state.lore());
  const sources = moduleLorebookSources(lore, moduleLorebooks, character.worldBookIds);
  const lorebookHost = [...sources.character, ...sources.modules];
  return {
    ...config, charName: character.name ?? '', userName: persona?.name ?? '', personaText: persona?.description ?? '',
    personaImageId: persona?.imageId ?? null, personaImage: imageUrlFromId(persona?.imageId) ?? '',
    chatAuthorsNote: note && typeof note === 'object' ? note as DisplaySnapshot['chatAuthorsNote'] : null,
    character: {
      ...config.character, description: character.description ?? '', firstMessage: character.firstMessage ?? '',
      personality: String(character.personality ?? ''), scenario: String(character.scenario ?? ''),
      exampleDialogue: String(character.mes_example ?? ''), mainPrompt: String(character.system_prompt ?? ''),
      postHistoryInstructions: String(character.post_history_instructions ?? ''), creatorNotes: String(character.creator_notes ?? ''),
      alternateGreetings: character.alternate_greetings as string[] ?? [],
      imageId: character.imageId ?? null, image: imageUrlFromId(character.imageId) ?? '',
      selectedAlternateGreetingIndex: toRisuFirstMessageIndex(state.metadata('activeGreetingIndex') as number | undefined ?? view.greetingIndex),
      ...(view.greeting !== undefined ? { selectedGreeting: view.greeting } : {}),
    },
    ...(config.onboarding ? { onboardingDone: state.metadata(ONBOARDING_DONE_KEY) === true } : {}),
    messagesHost, chat: buildDisplayChatState(messagesHost),
    vars: { local: state.variables(), global: state.globalVariables(), chat: {} },
    lorebookHost, lorebook: [...sources.character.map(lumiEntryToRisuLore),
      ...readLocalLore({ [LOCAL_LORE_KEY]: state.metadata(LOCAL_LORE_KEY) }).map(lumiEntryToRisuLore), ...sources.modules.map(lumiEntryToRisuLore)],
  };
}
