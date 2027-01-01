import { TranslationError } from '../errors.js';
import { removeThoughts } from './thoughts.js';

export interface ChatMLPart {
  readonly role: 'system' | 'user' | 'assistant';
  readonly content: string;
}

// Risu's parseChatML splits before CBS. A macro result must never create a new role.
export function parseChatML(text: string): ChatMLPart[] {
  const source = text.trim();
  const parts = source.split('<|im_start|>').filter(Boolean);
  if (!source.startsWith('<|im_start|>') || !parts.length) {
    throw new TranslationError('risup/invalid_chatml', 'ChatML requires a message starting with <|im_start|>.');
  }
  return parts.map(part => {
    const header = /^(system|user|assistant)(?:<\|im_sep\|>| |\n)/.exec(part);
    const role = header?.[1] === 'system' || header?.[1] === 'assistant' ? header[1] : 'user';
    const content = removeThoughts(part.slice(header?.[0].length ?? 0).trim().replace(/<\|im_end\|>$/, ''));
    return { role, content };
  });
}
