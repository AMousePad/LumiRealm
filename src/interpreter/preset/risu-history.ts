import { evaluateOwnedPresetBlock, replaceSlotOnce, type OwnedPresetBlockEvalInput } from './runtime-evaluator.js';

type Role = 'assistant' | 'user' | 'system';
type Example = { role: Role; content: string; name?: string };
type Turn = { role: Role; content: string; greeting?: boolean };

// Risu exampleMessage splits only the speaker line at the second colon.
function parseExamples(source: string, charName: string): Example[] {
  const examples: Example[] = [];
  let current: Example | undefined;
  for (const line of source.split('\n')) {
    const text = line.trim();
    const lower = text.toLocaleLowerCase();
    if (lower === '<start>') {
      examples.push({ role: 'system', content: '[Start a new chat]' });
      current = undefined;
      continue;
    }
    const assistant = lower.startsWith('{{char}}:') || lower.startsWith('<bot>:') || lower.startsWith(charName + ':');
    if (assistant || lower.startsWith('{{user}}:') || lower.startsWith('<user>:')) {
      const role = assistant ? 'assistant' : 'user';
      current = { role, name: 'example_' + role, content: text.split(':', 2)[1]!.trimStart() };
      examples.push(current);
    } else if (current) current.content += '\n' + text;
  }
  return examples;
}

function isTurn(value: unknown): value is Turn {
  const turn = value as Partial<Turn> | null;
  return typeof turn?.content === 'string'
    && (turn.role === 'user' || turn.role === 'assistant' || turn.role === 'system')
    && (turn.greeting === undefined || typeof turn.greeting === 'boolean');
}

// runCurrentChatFunction updates earlier turns before later turns can reference them.
export function prepareRisuMessageFrame(input: OwnedPresetBlockEvalInput, turns: unknown) {
  if (!Array.isArray(turns)) throw new TypeError('Missing preset message frame');
  const times = input.chat.messages?.length === turns.length ? input.chat.messages : undefined;
  const messages = turns.map((turn, index) => {
    if (!isTurn(turn) || turn.greeting) throw new TypeError('Invalid preset message frame');
    return { role: turn.role, content: turn.content, createdAt: times?.[index]?.createdAt ?? 0 };
  });
  const chat: Record<string, string> = Object.assign(Object.create(null), input.variables.chat);
  const writes = new Map<string, string>();
  const frameVarSink = (key: string, value: string | null) => {
    if (value === null) return;
    writes.set(key, value);
    chat[key] = value;
  };
  for (const message of messages) {
    if (!/\{[{#]|<(?:user|char|bot)>/i.test(message.content)) continue;
    message.content = evaluateOwnedPresetBlock({
      ...input, template: message.content, blockMeta: { type: 'history', itemIndex: -1, baselineSha256: '' },
      chat: { ...input.chat, messages }, variables: { ...input.variables, chat }, frameVarSink,
    });
  }
  return {
    examples: [], turns: messages.map(({ role, content }) => ({ role, content })),
    variables: Object.fromEntries(writes),
  };
}

export function renderRisuHistory(input: OwnedPresetBlockEvalInput, turns: unknown) {
  if (!Array.isArray(turns)) throw new TypeError('Missing preset history turns');
  const settings = input.presetMeta?.promptSettings;
  // runCurrentChatFunction expands stored messages before sendChat assigns roles.
  const render = (template: string): string => /\{[{#]|<(?:user|char|bot)>/i.test(template) ? evaluateOwnedPresetBlock({
    ...input, template, blockMeta: { type: 'history', itemIndex: -1, baselineSha256: '' },
  }) : template;
  const examples = parseExamples(input.template, input.charName);
  for (const example of examples) example.content = render(example.content);
  return {
    examples,
    turns: turns.map(turn => {
      if (!isTurn(turn)) throw new TypeError('Invalid preset history turn');
      let role = turn.role;
      let content = render(turn.content);
      if (turn.greeting) {
        if (settings?.sendName) return { role, content: input.charName + ': ' + content, nameAdded: true };
        return { role, content };
      }
      if (settings?.sendName && role !== 'system') {
        const form = settings.groupTemplate || "<{{char}}'s Message>\n{{slot}}\n</{{char}}'s Message>";
        content = replaceSlotOnce(render(form), content);
        role = settings.groupOtherBotRole ?? 'assistant';
      }
      return { role, content };
    }),
  };
}
