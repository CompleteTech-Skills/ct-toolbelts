import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateLoadScore } from '../packages/core/src/load-score.ts';

const loadedTools = (count, tokensEach) => Array.from({ length: count }, () => ({
  kind: 'tool',
  tokens: tokensEach,
  loaded: true,
  definitionInContext: true,
}));

const loadedSkills = (tokensEach) => [{
  kind: 'skill',
  tokens: tokensEach,
  loaded: true,
}];

test('matches the five examples, including free space later in a session', () => {
  const cases = [
    [loadedTools(20, 900), { totalContext: 1_000_000 }, 14.5, '14.5'],
    [loadedTools(20, 300), { totalContext: 200_000 }, 17.5, '17.5'],
    [loadedTools(20, 900), { totalContext: 200_000 }, 32.5, '32.5'],
    [loadedTools(20, 300), { freeContext: 32_000, residentLoadTokens: 0 }, 56.875, '56.9'],
    [loadedTools(20, 900), { freeContext: 60_000, residentLoadTokens: 0 }, 85, '85'],
  ];

  for (const [items, context, raw, display] of cases) {
    const result = calculateLoadScore({ items, ...context });
    assert.equal(result.rawScore, raw);
    assert.equal(result.display, display);
  }
});

test('counts only Toolbelts loaded skills and tools whose definitions are in context', () => {
  const result = calculateLoadScore({
    items: [
      ...loadedTools(2, 100),
      { kind: 'tool', tokens: 500, loaded: true, definitionInContext: false },
      { kind: 'tool', tokens: 500, loaded: false, definitionInContext: true },
      { kind: 'skill', tokens: 100, loaded: false },
      ...loadedSkills(200),
    ],
    totalContext: 10_000,
  });
  assert.equal(result.itemCount, 3);
  assert.equal(result.tokensUsed, 400);
});

test('counts a resident load once when context is supplied as free space plus resident tokens', () => {
  const result = calculateLoadScore({
    items: loadedTools(20, 300),
    freeContext: 32_000,
    residentLoadTokens: 8_000,
  });
  assert.equal(result.tokensUsed, 14_000);
  assert.equal(result.contextCapacity, 40_000);
  assert.equal(result.percentUsed, 35);
  assert.equal(result.display, '97.5');
});

test('supports a configurable multiplier', () => {
  const result = calculateLoadScore({
    items: loadedTools(20, 900),
    totalContext: 200_000,
    multiplier: 2,
  });
  assert.equal(result.rawScore, 19);
  assert.equal(result.display, '19');
});

test('handles zero items and a zero token load', () => {
  const result = calculateLoadScore({ items: [], totalContext: 100_000 });
  assert.equal(result.rawScore, 0);
  assert.equal(result.display, '0');
  assert.equal(result.level, 'good');
});

test('returns an unknown score when context capacity is unavailable', () => {
  const result = calculateLoadScore({ items: loadedTools(1, 100) });
  assert.equal(result.rawScore, null);
  assert.equal(result.display, 'unknown');
  assert.equal(result.level, null);
});

test('rounds half up once to tenths and drops trailing zeroes', () => {
  const tie = calculateLoadScore({
    items: [],
    freeContext: 0,
    residentLoadTokens: 100,
    multiplier: 0.005,
  });
  assert.equal(tie.rawScore, 0.25);
  assert.equal(tie.display, '0.3');

  const trailingZero = calculateLoadScore({
    items: loadedTools(2, 0),
    totalContext: 1_000_000,
  });
  assert.equal(trailingZero.rawScore, 1);
  assert.equal(trailingZero.display, '1');
});

test('classifies by the displayed score at 25, 50 and 75', () => {
  const at = (score) => calculateLoadScore({
    items: loadedTools(1, 12_400),
    totalContext: 100_000,
    multiplier: (score * 2 - 1) / 12.4,
  });

  assert.equal(at(24.96).display, '25');
  assert.equal(at(24.96).level, 'warning');
  assert.equal(at(25).level, 'warning');
  assert.equal(at(50).level, 'slow-down');
  assert.equal(at(75).level, 'strong-warning');
});
