import { expect, test } from 'bun:test';
import { isQuestionAnswered, parseMultipleValue, readActiveOnboarding, toggleMultipleValue } from '../../src/core/onboarding.js';

test('keeps only enabled onboarding that has something to show', () => {
  const question = { title: 'Class', varName: 'cls', options: [] };
  for (const raw of [undefined, null, 'x', {}, { questions: [question] }, { enabled: 'true', questions: [question] },
    { enabled: true, questions: [] }, { enabled: true, questions: 'x' }, { enabled: true, mode: 'html', html: '  ', questions: [question] }]) {
    expect(readActiveOnboarding(raw)).toBeUndefined();
  }
  expect(readActiveOnboarding({ enabled: true, questions: [question] })?.mode).toBe('form');
  expect(readActiveOnboarding({ enabled: true, mode: 'html', html: '<p>x</p>' })?.html).toBe('<p>x</p>');
});

test('coerces malformed fields the way Risu does', () => {
  expect(readActiveOnboarding({
    enabled: true, mode: 'other', title: 5, fullCustomHTML: 1, floatingButton: true, floatingButtonHTML: null,
    questions: [null, 'x', { title: 'A', type: 'slider', varName: 'a', required: 'yes', options: [null, { label: 'L', value: 3 }] },
      { type: 'text', varName: 'b', required: true, options: {} }],
  })).toEqual({
    mode: 'form', title: '', description: '', html: '', fullCustomHTML: false, floatingButton: true, floatingButtonHTML: '',
    questions: [
      { title: 'A', description: '', type: 'single', varName: 'a', required: false, placeholder: '', options: [{ label: 'L', value: '' }] },
      { title: '', description: '', type: 'text', varName: 'b', required: true, placeholder: '', options: [] },
    ],
  });
});

test('stores multiple choices as a JSON array', () => {
  expect(toggleMultipleValue(undefined, 'a')).toBe('["a"]');
  expect(toggleMultipleValue('["a"]', 'b')).toBe('["a","b"]');
  expect(toggleMultipleValue('["a","b"]', 'a')).toBe('["b"]');
  expect(toggleMultipleValue('plain', 'b')).toBe('["plain","b"]');
  expect(parseMultipleValue('[1,true]')).toEqual(['1', 'true']);
  expect(parseMultipleValue('{"a":1}')).toEqual(['{"a":1}']);
  expect(parseMultipleValue('')).toEqual([]);
});

test('an empty array or blank text leaves a question unanswered', () => {
  const question = { title: '', description: '', varName: 'v', required: true, placeholder: '', options: [] } as const;
  expect(isQuestionAnswered({ ...question, type: 'multiple' }, '[]')).toBe(false);
  expect(isQuestionAnswered({ ...question, type: 'multiple' }, '["a"]')).toBe(true);
  expect(isQuestionAnswered({ ...question, type: 'text' }, '  ')).toBe(false);
  expect(isQuestionAnswered({ ...question, type: 'single' }, '0')).toBe(true);
});
