import { describe, expect, it } from 'vitest';
import { stem } from '../../src/answer/stem';

describe('stem (overlap comparisons only)', () => {
  it.each([
    ['purchases', 'purchase'],
    ['expenses', 'expense'],
    ['responses', 'response'],
    ['licenses', 'license'],
    ['houses', 'house'],
    ['cases', 'case'],
    ['uses', 'use'],
    ['rules', 'rule'],
  ])('%s and %s compare equal', (a, b) => expect(stem(a)).toBe(stem(b)));

  it.each([
    ['refunds', 'refund'],
    ['Refund', 'refund'],
    ['policies', 'policy'],
    ['classes', 'class'],
    ['boxes', 'box'],
    ['matches', 'match'],
    ['wishes', 'wish'],
    ['buzzes', 'buzz'],
    ['days', 'day'],
    ["company's", 'company'],
    ['glass', 'glass'],
    ['status', 'status'],
    ['analysis', 'analysis'],
    ['30', '30'],
    ['4,812', '4,812'],
    ['gas', 'gas'], // would leave < 3 chars: unchanged
    ['yes', 'yes'],
    ['ties', 'ties'],
  ])('%s -> %s', (word, want) => expect(stem(word)).toBe(want));
});
