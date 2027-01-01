import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SCORE_SETTINGS,
  scoreWithSettings,
} from "../packages/core/src/score-settings.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  compareScoreSettingsRoundingCollision,
  scoreSettingsRoundingCollisionSection,
} from "../packages/picker/src/score-settings-rounding-collision.ts";

const defaultCollision = [
  {
    name: "Two items with a larger space share",
    input: {
      items: Array.from({ length: 2 }, () => ({
        kind: "tool",
        tokens: 600,
        loaded: true,
      })),
      totalContext: 100_000,
    },
  },
  {
    name: "Four items with a smaller space share",
    input: {
      items: Array.from({ length: 4 }, () => ({
        kind: "tool",
        tokens: 200,
        loaded: true,
      })),
      totalContext: 100_000,
    },
  },
];

function render(examples, saved, proposed) {
  return renderPage({
    title: "Space share range",
    body: [scoreSettingsRoundingCollisionSection(examples, saved, proposed)],
    announcement: null,
  });
}

test("avoids premature overflow when intermediate product overflows but share is finite", () => {
  const examples = [
    {
      name: "Two tokens at 100 capacity",
      input: {
        items: [{ kind: "tool", tokens: 2, loaded: true }],
        totalContext: 100,
      },
    },
    {
      name: "Three tokens at 100 capacity",
      input: {
        items: [{ kind: "tool", tokens: 3, loaded: true }],
        totalContext: 100,
      },
    },
  ];
  const saved = { ...DEFAULT_SCORE_SETTINGS, multiplier: 1e308 };
  const proposed = { ...DEFAULT_SCORE_SETTINGS, multiplier: Number.MAX_VALUE };

  const result = compareScoreSettingsRoundingCollision(
    examples,
    saved,
    proposed,
  );
  assert.equal(result.valid, true);
  assert.equal(result.saved[0].countShare, 0.5);
  assert.equal(result.saved[0].spaceShare, 1e308);
  assert.equal(result.saved[1].countShare, 0.5);
  assert.equal(result.saved[1].spaceShare, 1.5e308);
  assert.equal(result.proposed[0].spaceShare, Number.MAX_VALUE);
  assert.equal(result.proposed[1].spaceShare, Infinity);

  const html = render(examples, saved, proposed);
  assert.match(html, /space share 1e\+308/);
  assert.match(html, /space share 1\.5e\+308/);
  assert.match(html, /exceeds the representable number range/);
  assert.match(html, /space share unrepresentable/);
  assert.doesNotMatch(html, /space share Infinity/);
  assert.doesNotMatch(html, /Capacity is unknown/);
});

test("distinguishes unrepresentable space share from unknown capacity", () => {
  const examples = [
    {
      name: "Known capacity above range",
      input: {
        items: [{ kind: "tool", tokens: 4, loaded: true }],
        totalContext: 100,
      },
    },
    {
      name: "Missing capacity",
      input: {
        items: [{ kind: "tool", tokens: 2, loaded: true }],
      },
    },
  ];
  const saved = { ...DEFAULT_SCORE_SETTINGS, multiplier: 1e308 };
  const proposed = { ...DEFAULT_SCORE_SETTINGS, multiplier: 1 };

  const result = compareScoreSettingsRoundingCollision(
    examples,
    saved,
    proposed,
  );
  assert.equal(result.valid, true);
  assert.equal(result.saved[0].spaceShare, Infinity);
  assert.equal(result.saved[0].score.level, "strong-warning");
  assert.equal(result.saved[1].spaceShare, null);
  assert.equal(result.saved[1].score.level, null);
  assert.equal(result.proposed[0].spaceShare, 2);
  assert.equal(result.proposed[1].spaceShare, null);
  assert.match(result.explanation, /Capacity is unknown/);
  assert.match(result.explanation, /unrepresentable/);

  const html = render(examples, saved, proposed);
  assert.match(html, /space share unrepresentable/);
  assert.match(html, /space share unknown/);
  assert.match(html, /space share 2/);
  assert.match(html, /exceeds the finite number range/);
});

test("preserves tiny positive space shares including beside a large item count", () => {
  const examples = [
    {
      name: "Tiny multiplier share",
      input: {
        items: [{ kind: "tool", tokens: 2, loaded: true }],
        totalContext: 100,
      },
    },
    {
      name: "Large item count with tiny space share",
      input: {
        items: [{ kind: "tool", tokens: 1, loaded: true }],
        residentCount: 1e15,
        residentTokens: 0,
        totalContext: 1000,
      },
    },
  ];
  const saved = { ...DEFAULT_SCORE_SETTINGS, multiplier: 1e-300 };
  const proposed = { ...DEFAULT_SCORE_SETTINGS, multiplier: 1e-10 };

  const result = compareScoreSettingsRoundingCollision(
    examples,
    saved,
    proposed,
  );
  assert.equal(result.valid, true);
  assert.equal(result.saved[0].spaceShare, 1e-300);
  assert.equal(result.proposed[0].spaceShare, 1e-10);
  assert.equal(result.saved[1].countShare, (1e15 + 1) / 2);
  assert.equal(result.saved[1].spaceShare, 5e-302);
  assert.equal(result.proposed[1].spaceShare, 5e-12);

  // Also check subnormal Number.MIN_VALUE boundary: 2/100 * 5e-324 / 2 = 5e-324.
  const subnormal = compareScoreSettingsRoundingCollision(
    examples,
    { ...DEFAULT_SCORE_SETTINGS, multiplier: Number.MIN_VALUE },
    DEFAULT_SCORE_SETTINGS,
  );
  assert.equal(subnormal.valid, true);
  assert.equal(subnormal.saved[0].spaceShare, Number.MIN_VALUE);
  assert.ok(subnormal.saved[0].spaceShare > 0);
});

test("keeps zero cost, zero capacity, and half-up level comparison consistent", () => {
  const zeroAndUnknown = [
    {
      name: "Zero tokens at large multiplier",
      input: {
        items: [{ kind: "tool", tokens: 0, loaded: true }],
        totalContext: 100,
      },
    },
    {
      name: "Zero capacity",
      input: {
        items: [{ kind: "tool", tokens: 2, loaded: true }],
        totalContext: 0,
      },
    },
  ];
  const saved = { ...DEFAULT_SCORE_SETTINGS, multiplier: 1e308 };
  const proposed = {
    warning: 0.5,
    slowDown: 1,
    strongWarning: 2,
    multiplier: 1,
  };

  const result = compareScoreSettingsRoundingCollision(
    zeroAndUnknown,
    saved,
    proposed,
  );
  assert.equal(result.valid, true);
  assert.equal(result.saved[0].spaceShare, 0);
  assert.equal(result.saved[0].countShare, 0.5);
  assert.deepEqual(
    result.saved[0].score,
    scoreWithSettings(zeroAndUnknown[0].input, saved),
  );
  assert.equal(result.saved[1].spaceShare, null);
  assert.equal(result.saved[1].score.display, "unknown");
  assert.equal(result.saved[1].score.level, null);
  assert.equal(result.proposed[0].spaceShare, 0);
  assert.deepEqual(
    result.proposed[0].score,
    scoreWithSettings(zeroAndUnknown[0].input, proposed),
  );

  // Verify half-up tie display and level match scoreWithSettings.
  const halfUp = [
    {
      name: "Half-up tie",
      input: {
        items: [{ kind: "tool", tokens: 500, loaded: true }],
        totalContext: 100_000,
      },
    },
    defaultCollision[0],
  ];
  const tieResult = compareScoreSettingsRoundingCollision(
    halfUp,
    { warning: 2.5, slowDown: 4, strongWarning: 10, multiplier: 8 },
    DEFAULT_SCORE_SETTINGS,
  );
  assert.equal(tieResult.valid, true);
  assert.equal(tieResult.saved[0].score.display, "2.5");
  assert.equal(tieResult.saved[0].score.level, "warning");
  assert.deepEqual(
    tieResult.saved[0].score,
    scoreWithSettings(halfUp[0].input, {
      warning: 2.5,
      slowDown: 4,
      strongWarning: 10,
      multiplier: 8,
    }),
  );
});

test("leaves default collision examples and rendered text unchanged", () => {
  const savedBefore = structuredClone(DEFAULT_SCORE_SETTINGS);
  const result = compareScoreSettingsRoundingCollision(
    defaultCollision,
    DEFAULT_SCORE_SETTINGS,
    DEFAULT_SCORE_SETTINGS,
  );

  assert.equal(result.valid, true);
  assert.equal(result.savedShareDisplay, true);
  assert.deepEqual(
    result.saved.map(({ score, countShare, spaceShare }) => [
      score.rawScore,
      score.display,
      score.level,
      countShare,
      spaceShare,
    ]),
    [
      [4, "4", "good", 1, 3],
      [4, "4", "good", 2, 2],
    ],
  );
  assert.deepEqual(DEFAULT_SCORE_SETTINGS, savedBefore);
  assert.equal(
    result.explanation,
    "Both loads round to the same displayed score under saved settings. A threshold change can change their level labels, but cannot distinguish these equal displays.",
  );

  const html = render(
    defaultCollision,
    DEFAULT_SCORE_SETTINGS,
    DEFAULT_SCORE_SETTINGS,
  );
  assert.match(html, /count share 1; space share 3/);
  assert.match(html, /count share 2; space share 2/);
  assert.doesNotMatch(html, /unrepresentable|exceeds the finite number range/);
});
