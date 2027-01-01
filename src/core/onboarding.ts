export interface OnboardingQuestion {
  readonly title: string;
  readonly description: string;
  readonly type: 'single' | 'multiple' | 'text';
  readonly varName: string;
  readonly required: boolean;
  readonly placeholder: string;
  readonly options: readonly { readonly label: string; readonly value: string }[];
}

export interface CardOnboarding {
  readonly mode: 'form' | 'html';
  readonly title: string;
  readonly description: string;
  readonly html: string;
  readonly fullCustomHTML: boolean;
  readonly floatingButton: boolean;
  readonly floatingButtonHTML: string;
  readonly questions: readonly OnboardingQuestion[];
}

export const ONBOARDING_DONE_KEY = 'lumirealm_onboarding_done';

const str = (value: unknown): string => (typeof value === 'string' ? value : '');

function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter((item) => item && typeof item === 'object') : [];
}

/** Risu's normalizeOnboarding and getActiveOnboarding: undefined when disabled or empty. */
export function readActiveOnboarding(raw: unknown): CardOnboarding | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const data = raw as Record<string, unknown>;
  if (data['enabled'] !== true) return undefined;
  const onboarding: CardOnboarding = {
    mode: data['mode'] === 'html' ? 'html' : 'form',
    title: str(data['title']),
    description: str(data['description']),
    html: str(data['html']),
    fullCustomHTML: data['fullCustomHTML'] === true,
    floatingButton: data['floatingButton'] === true,
    floatingButtonHTML: str(data['floatingButtonHTML']),
    questions: records(data['questions']).map((question) => ({
      title: str(question['title']),
      description: str(question['description']),
      type: question['type'] === 'multiple' || question['type'] === 'text' ? question['type'] : 'single',
      varName: str(question['varName']),
      required: question['required'] === true,
      placeholder: str(question['placeholder']),
      options: records(question['options']).map((option) => ({ label: str(option['label']), value: str(option['value']) })),
    })),
  };
  const hasContent = onboarding.mode === 'html' ? onboarding.html.trim() !== '' : onboarding.questions.length > 0;
  return hasContent ? onboarding : undefined;
}

// Multiple-choice answers are stored as a JSON array, the format CBS array macros read.
export function parseMultipleValue(value: string | undefined): string[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (Array.isArray(parsed)) return parsed.map(String);
  } catch { /* A plain string is a single choice. */ }
  return [value];
}

export function toggleMultipleValue(current: string | undefined, value: string): string {
  const values = parseMultipleValue(current);
  const index = values.indexOf(value);
  if (index === -1) values.push(value);
  else values.splice(index, 1);
  return JSON.stringify(values);
}

export function isQuestionAnswered(question: OnboardingQuestion, value: string | undefined): boolean {
  return question.type === 'multiple' ? parseMultipleValue(value).length > 0 : !!value?.trim();
}
