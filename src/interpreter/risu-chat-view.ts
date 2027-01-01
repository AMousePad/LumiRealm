import type { HostMessage } from './host.js';

export interface RisuChatView {
  readonly messages: HostMessage[];
  readonly adjustments: readonly string[];
  readonly greeting?: string;
  readonly greetingIndex?: number;
}

export interface BuildRisuChatViewInput {
  readonly messages: readonly HostMessage[];
  // Empty rows a script wrote are real Risu messages, not the host's generation placeholder.
  readonly scriptEmptyIds?: ReadonlySet<string>;
}

export function buildRisuChatView(input: BuildRisuChatViewInput): RisuChatView {
  const messages: HostMessage[] = input.messages.map((m) => ({ ...m }));
  const adjustments: string[] = [];

  // The host stages an empty assistant row before generation starts, and the last message must be the user's.
  let stripped = 0;
  while (messages.length > 0) {
    const last = messages[messages.length - 1]!;
    if (last.role === 'assistant' && (!last.content || last.content === '') && !input.scriptEmptyIds?.has(last.id)) {
      messages.pop();
      stripped++;
    } else {
      break;
    }
  }
  if (stripped > 0) adjustments.push(`stripped:${stripped}-trailing-empty-assistant`);

  // Risu's chat.message excludes the greeting. Including it would shift every position a card computes from
  // the chat length by one.
  let greeting: string | undefined;
  let greetingIndex: number | undefined;
  if (messages.length > 0 && messages[0]!.role !== 'user') {
    greeting = messages[0]!.content;
    greetingIndex = messages[0]!.greetingIndex;
    messages.shift();
    adjustments.push('stripped:1-leading-greeting');
  }

  return greeting !== undefined
    ? {
        messages,
        adjustments,
        greeting,
        ...(greetingIndex !== undefined ? { greetingIndex } : {}),
      }
    : { messages, adjustments };
}
