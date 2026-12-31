import type { TriggerScript } from '../schemas/triggerscript.js';

export function hasTriggerTemplate(value: string): boolean {
  return /\{[{#]|<(?:user|char|bot)>/i.test(value);
}

export function triggerNeedsTemplates(trigger: TriggerScript): boolean {
  const conditions = trigger.conditions ?? [];
  // Script bodies are never parsed, so braces in their source do not need a context.
  const effects = trigger.effect.filter(effect => effect.type !== 'triggerlua' && effect.type !== 'triggercode');
  // Variable entry conditions also parse the stored value, which is not known
  // until execution. Other operands parse their literal field before lookup.
  if (conditions.some(condition => condition.type === 'var')) return true;
  return [...conditions, ...effects].some(entry =>
    Object.values(entry).some(value => typeof value === 'string' && hasTriggerTemplate(value)),
  );
}
