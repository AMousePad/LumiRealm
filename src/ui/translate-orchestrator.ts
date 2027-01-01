import type { FrontendToBackend } from '../types/messages.js';
import { CHARACTER_TOGGLE_OWNER } from '../core/toggle-syntax.js';
import { forgetFailedTranslations, getTranslator, scriptLangFromText } from './browser-translator.js';

export interface TranslateOrchestratorOpts {
  readonly sendToBackend: (msg: FrontendToBackend) => void;
  readonly log: { info(s: string): void; warn(s: string): void; error(s: string, ...rest: unknown[]): void };
}

interface ModuleScope {
  kind: 'module';
  moduleId: string;
}
interface CharacterScope {
  kind: 'character';
  characterId: string;
}
type Scope = ModuleScope | CharacterScope;

const FLUSH_INTERVAL_MS = 250;

export type TranslateKind = 'name' | 'description' | 'comment' | 'toggle';

export interface TranslateOrchestrator {
  // Returns `original` if browser translator is unavailable or text is empty.
  request(scope: Scope, key: string, original: string, kind: TranslateKind): Promise<string>;
  // Pin a source language for a scope. Skips per-string detection inside the scope.
  setScopeLang(scope: Scope, lang: string | null): void;
  flush(): void;
  /** Lets strings that came back untranslated be asked for again. */
  retryFailed(): void;
  destroy(): void;
}

let singleton: TranslateOrchestrator | null = null;

export function initTranslateOrchestrator(opts: TranslateOrchestratorOpts): TranslateOrchestrator {
  if (singleton !== null) return singleton;
  const created = setupTranslateOrchestrator(opts);
  const shared: TranslateOrchestrator = {
    ...created,
    destroy() {
      created.destroy();
      if (singleton === shared) singleton = null;
    },
  };
  singleton = shared;
  return shared;
}

export function retryFailedTranslations(): void {
  forgetFailedTranslations();
  singleton?.retryFailed();
}

export function getTranslateOrchestrator(): TranslateOrchestrator | null {
  return singleton;
}

// Convenience helpers used by render paths. No-op when orchestrator absent.
export async function translateModuleName(moduleId: string, name: string): Promise<string> {
  return singleton?.request({ kind: 'module', moduleId }, 'name', name, 'name') ?? name;
}

export async function translateCharacterName(characterId: string, name: string): Promise<string> {
  return singleton?.request({ kind: 'character', characterId }, 'name', name, 'name') ?? name;
}

export async function translateModuleDescription(moduleId: string, desc: string): Promise<string> {
  return singleton?.request({ kind: 'module', moduleId }, 'description', desc, 'description') ?? desc;
}

export async function translateLorebookComment(
  scope: { kind: 'module'; moduleId: string } | { kind: 'character'; characterId: string },
  sourceHash: string,
  comment: string,
): Promise<string> {
  return singleton?.request(scope, sourceHash, comment, 'comment') ?? comment;
}

function toggleScope(ownerId: string): Scope {
  return ownerId.startsWith(CHARACTER_TOGGLE_OWNER)
    ? { kind: 'character', characterId: ownerId.slice(CHARACTER_TOGGLE_OWNER.length) }
    : { kind: 'module', moduleId: ownerId };
}

export async function translateToggleText(ownerId: string, original: string): Promise<string> {
  // Toggle row identity IS the text itself, so key === original.
  return singleton?.request(toggleScope(ownerId), original, original, 'toggle') ?? original;
}

export async function translateToggleOwner(ownerId: string, name: string): Promise<string> {
  return singleton?.request(toggleScope(ownerId), 'name', name, 'name') ?? name;
}

export function setToggleOwnerLang(ownerId: string, lang: string | null): void {
  singleton?.setScopeLang(toggleScope(ownerId), lang);
}

// `lang === null` means the scope is already in the target language, skip translation.
// `lang === undefined` resets the scope so the next request falls back to per-string detection.
export function setModuleScopeLang(moduleId: string, lang: string | null): void {
  singleton?.setScopeLang({ kind: 'module', moduleId }, lang);
}

export function setCharacterScopeLang(characterId: string, lang: string | null): void {
  singleton?.setScopeLang({ kind: 'character', characterId }, lang);
}

export function setupTranslateOrchestrator(opts: TranslateOrchestratorOpts): TranslateOrchestrator {
  const inFlight = new Map<string, Promise<string>>();
  const untranslated = new Set<string>();
  const scopeLangs = new Map<string, string | null>();
  const moduleBatches = new Map<string, {
    name?: { translated: string };
    description?: { translated: string };
    lorebook: Map<string, string>;
    toggles: Map<string, string>;
  }>();
  const characterBatches = new Map<string, {
    name?: { translated: string };
    lorebook: Map<string, string>;
    toggles: Map<string, string>;
  }>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let destroyed = false;

  function scopeBatchKey(scope: Scope): string {
    return scope.kind === 'module' ? `m:${scope.moduleId}` : `c:${scope.characterId}`;
  }

  function inFlightKey(scope: Scope, key: string, original: string): string {
    return `${scopeBatchKey(scope)}|${key}|${original}`;
  }

  function setScopeLang(scope: Scope, lang: string | null): void {
    const key = scopeBatchKey(scope);
    // Panels classify different strings of one scope, so "already English" must not undo a detected language.
    if (lang === null && scopeLangs.get(key)) return;
    scopeLangs.set(key, lang);
  }

  /** Null means the text is already in the target language. */
  function sourceLang(scope: Scope, text: string): string | null | undefined {
    const scopeLang = scopeLangs.get(scopeBatchKey(scope));
    const own = scriptLangFromText(text);
    if (own === 'ko' || own === 'ja') return own;
    return scopeLang === null ? own : scopeLang ?? own ?? undefined;
  }

  function scheduleFlush(): void {
    if (destroyed) return;
    if (timer !== null) return;
    timer = setTimeout(flush, FLUSH_INTERVAL_MS);
  }

  function flush(): void {
    if (timer !== null) { clearTimeout(timer); timer = null; }
    for (const [moduleId, batch] of moduleBatches.entries()) {
      const lorebook: Array<{ sourceHash: string; comment?: string }> = [];
      for (const [hash, comment] of batch.lorebook.entries()) {
        lorebook.push({ sourceHash: hash, comment });
      }
      const toggles: Array<{ original: string; translated: string }> = [];
      for (const [original, translated] of batch.toggles.entries()) {
        toggles.push({ original, translated });
      }
      const msg: FrontendToBackend = {
        type: 'cache_module_translation',
        moduleId,
        lang: 'en',
        ...(batch.name !== undefined ? { name: batch.name.translated } : {}),
        ...(batch.description !== undefined ? { description: batch.description.translated } : {}),
        ...(lorebook.length > 0 ? { lorebook } : {}),
        ...(toggles.length > 0 ? { toggles } : {}),
      };
      opts.sendToBackend(msg);
    }
    moduleBatches.clear();
    for (const [characterId, batch] of characterBatches.entries()) {
      const lorebook: Array<{ sourceHash: string; comment?: string }> = [];
      for (const [hash, comment] of batch.lorebook.entries()) {
        lorebook.push({ sourceHash: hash, comment });
      }
      opts.sendToBackend({
        type: 'cache_character_translation',
        characterId,
        lang: 'en',
        ...(batch.name !== undefined ? { name: batch.name.translated } : {}),
        ...(lorebook.length > 0 ? { lorebook } : {}),
        ...(batch.toggles.size > 0 ? { toggles: [...batch.toggles].map(([original, translated]) => ({ original, translated })) } : {}),
      });
    }
    characterBatches.clear();
  }

  function enqueue(scope: Scope, key: string, kind: TranslateKind, translated: string): void {
    if (scope.kind === 'module') {
      let batch = moduleBatches.get(scope.moduleId);
      if (!batch) {
        batch = { lorebook: new Map(), toggles: new Map() };
        moduleBatches.set(scope.moduleId, batch);
      }
      if (kind === 'name') batch.name = { translated };
      else if (kind === 'description') batch.description = { translated };
      else if (kind === 'toggle') batch.toggles.set(key, translated);
      else batch.lorebook.set(key, translated);
    } else {
      let batch = characterBatches.get(scope.characterId);
      if (!batch) {
        batch = { lorebook: new Map(), toggles: new Map() };
        characterBatches.set(scope.characterId, batch);
      }
      if (kind === 'name') batch.name = { translated };
      else if (kind === 'toggle') batch.toggles.set(key, translated);
      else batch.lorebook.set(key, translated);
    }
    scheduleFlush();
  }

  async function request(
    scope: Scope,
    key: string,
    original: string,
    kind: TranslateKind,
  ): Promise<string> {
    if (!original || original.trim().length === 0) return original;
    const flightKey = inFlightKey(scope, key, original);
    const existing = inFlight.get(flightKey);
    if (existing) return existing;
    const translator = getTranslator();
    if (!translator) return original;
    const source = sourceLang(scope, original);
    if (source === null) return original;
    const promise = (async () => {
      try {
        const translated = await translator.translateOne(original, source);
        if (translated && translated !== original) {
          enqueue(scope, key, kind, translated);
        } else {
          untranslated.add(flightKey);
        }
        return translated;
      } catch (err) {
        untranslated.add(flightKey);
        opts.log.warn(`translate-orchestrator: ${kind} ${flightKey} threw: ${err instanceof Error ? err.message : String(err)}`);
        return original;
      }
    })();
    inFlight.set(flightKey, promise);
    return promise;
  }

  return {
    request,
    setScopeLang,
    flush,
    retryFailed: () => {
      for (const key of untranslated) inFlight.delete(key);
      untranslated.clear();
    },
    destroy: () => {
      destroyed = true;
      flush();
      inFlight.clear();
      untranslated.clear();
      scopeLangs.clear();
    },
  };
}
