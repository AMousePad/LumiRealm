// Direct port of Risu parseToggleSyntax.

/** Owner id of the toggles a character brings itself: this prefix and the character id. Any other owner is a module. */
export const CHARACTER_TOGGLE_OWNER = 'character:';

interface SidebarToggleGroup {
  readonly key?: string;
  readonly value?: string;
  readonly type: 'group';
  readonly children: SidebarToggle[];
}

interface SidebarToggleGroupEnd {
  readonly key?: string;
  readonly value?: string;
  readonly type: 'groupEnd';
}

interface SidebarToggleCaption {
  readonly key?: string;
  readonly value?: string;
  readonly type: 'caption';
}

interface SidebarToggleDivider {
  readonly key?: string;
  readonly value?: string;
  readonly type: 'divider';
}

interface SidebarToggleSelect {
  readonly key: string;
  readonly value: string;
  readonly type: 'select';
  readonly options: readonly string[];
}

interface SidebarToggleInput {
  readonly key: string;
  readonly value: string;
  readonly type: 'text' | 'textarea' | undefined;
  readonly options?: readonly string[];
}

export type SidebarToggle =
  | SidebarToggleGroup
  | SidebarToggleGroupEnd
  | SidebarToggleCaption
  | SidebarToggleDivider
  | SidebarToggleSelect
  | SidebarToggleInput;

export function parseToggleSyntax(template: string | null | undefined): SidebarToggle[] {
  try {
    if (!template) return [];

    const out: SidebarToggle[] = [];
    const lines = template.split('\n');
    for (const line of lines) {
      const [keyRaw, valueRaw, typeRaw, optionRaw] = line.split('=');
      const key = keyRaw ?? '';
      const value = valueRaw ?? '';
      const type = typeRaw ?? '';

      if (type === 'group') {
        out.push({
          ...(key !== '' ? { key } : {}),
          ...(value !== '' ? { value } : {}),
          type: 'group',
          children: [],
        });
      } else if (type === 'groupEnd') {
        out.push({
          ...(key !== '' ? { key } : {}),
          ...(value !== '' ? { value } : {}),
          type: 'groupEnd',
        });
      } else if (type === 'divider') {
        out.push({
          ...(key !== '' ? { key } : {}),
          ...(value !== '' ? { value } : {}),
          type: 'divider',
        });
      } else if (type === 'caption' && value !== '') {
        out.push({
          ...(key !== '' ? { key } : {}),
          value,
          type: 'caption',
        });
      } else if (key !== '' && value !== '') {
        if (type === 'select') {
          out.push({
            key,
            value,
            type: 'select',
            options: optionRaw !== undefined && optionRaw !== '' ? optionRaw.split(',') : [],
          });
        } else if (type === 'text' || type === 'textarea') {
          out.push({
            key,
            value,
            type,
            options: optionRaw !== undefined && optionRaw !== '' ? optionRaw.split(',') : [],
          });
        } else {
          out.push({
            key,
            value,
            type: undefined,
            options: optionRaw !== undefined && optionRaw !== '' ? optionRaw.split(',') : [],
          });
        }
      }
    }
    return out;
  } catch {
    return [];
  }
}

/** Values Risu reads for toggles the user never touched, keyed by variable name. */
export function toggleDefaults(template: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const toggle of parseToggleSyntax(template)) {
    if (toggle.type === undefined || toggle.type === 'select') out['toggle_' + toggle.key] = '0';
    else if (toggle.type === 'text' || toggle.type === 'textarea') out['toggle_' + toggle.key] = '';
  }
  return out;
}

export function extractToggleKeys(flat: readonly SidebarToggle[]): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of flat) {
    if (t.type === 'group' || t.type === 'groupEnd' || t.type === 'caption' || t.type === 'divider') {
      continue;
    }
    if (t.key && !seen.has(t.key)) {
      seen.add(t.key);
      out.push(t.key);
    }
  }
  return out;
}
