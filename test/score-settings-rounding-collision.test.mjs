import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  compareScoreSettingsRoundingCollision,
  scoreSettingsRoundingCollisionSection,
} from "../packages/picker/src/score-settings-rounding-collision.ts";

const collision = [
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

test("same raw score displays together despite different count and space shares", () => {
  const result = compareScoreSettingsRoundingCollision(
    collision,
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
  assert.match(result.explanation, /same displayed score/);
});

test("multiplier edit can separate a collision; threshold edits alone cannot", () => {
  const result = compareScoreSettingsRoundingCollision(
    collision,
    DEFAULT_SCORE_SETTINGS,
    { ...DEFAULT_SCORE_SETTINGS, multiplier: 10, warning: 2.5, slowDown: 6.5 },
  );

  assert.equal(result.valid, true);
  assert.equal(result.savedShareDisplay, true);
  assert.equal(result.proposedShareDisplay, false);
  assert.equal(result.multiplierSeparatesDisplay, true);
  assert.deepEqual(
    result.proposed.map(({ score }) => [score.display, score.level]),
    [
      ["7", "slow-down"],
      ["6", "warning"],
    ],
  );
});

test("threshold-only edits keep identical displays and labels together", () => {
  const result = compareScoreSettingsRoundingCollision(
    collision,
    DEFAULT_SCORE_SETTINGS,
    {
      warning: 3.5,
      slowDown: 5,
      strongWarning: 7,
      multiplier: DEFAULT_SCORE_SETTINGS.multiplier,
    },
  );

  assert.equal(result.valid, true);
  assert.equal(result.multiplierChanged, false);
  assert.equal(result.proposedShareDisplay, true);
  assert.deepEqual(
    result.proposed.map(({ score }) => [score.display, score.level]),
    [
      ["4", "warning"],
      ["4", "warning"],
    ],
  );
});

test("half-up ties and restoring defaults are previewed without mutating inputs", () => {
  const tied = [
    {
      name: "Half-up tie",
      input: {
        items: [{ kind: "tool", tokens: 500, loaded: true }],
        totalContext: 100_000,
      },
    },
    collision[0],
  ];
  const current = {
    warning: 15,
    slowDown: 30,
    strongWarning: 45,
    multiplier: 8,
  };
  const currentBefore = structuredClone(current);
  const proposed = { ...DEFAULT_SCORE_SETTINGS };
  const result = compareScoreSettingsRoundingCollision(tied, current, proposed);

  assert.equal(result.valid, true);
  assert.equal(result.saved[0].score.display, "2.5");
  assert.equal(result.proposedSettings.multiplier, 5);
  assert.deepEqual(current, currentBefore);
  assert.deepEqual(proposed, DEFAULT_SCORE_SETTINGS);
});

test("unknown capacity stays unknown and invalid settings are explained", () => {
  const unknown = [
    { name: "No capacity one", input: { items: collision[0].input.items } },
    { name: "No capacity two", input: { items: collision[1].input.items } },
  ];
  const unknownResult = compareScoreSettingsRoundingCollision(
    unknown,
    DEFAULT_SCORE_SETTINGS,
    DEFAULT_SCORE_SETTINGS,
  );
  assert.equal(unknownResult.valid, true);
  assert.equal(unknownResult.saved[0].score.display, "unknown");
  assert.equal(unknownResult.saved[0].score.level, null);
  assert.equal(unknownResult.saved[0].spaceShare, null);
  assert.equal(unknownResult.savedShareDisplay, false);
  assert.equal(unknownResult.proposedShareDisplay, false);
  assert.match(unknownResult.explanation, /Capacity is unknown/);

  const unknownHtml = renderPage({
    title: "Unknown capacity",
    body: [
      scoreSettingsRoundingCollisionSection(unknown, DEFAULT_SCORE_SETTINGS, {
        ...DEFAULT_SCORE_SETTINGS,
        multiplier: 10,
      }),
    ],
    announcement: null,
  });
  assert.match(unknownHtml, /no score collision can be shown/);
  assert.doesNotMatch(
    unknownHtml,
    /multiplier does not separate|stay together/,
  );

  const invalid = compareScoreSettingsRoundingCollision(
    collision,
    DEFAULT_SCORE_SETTINGS,
    { warning: 50, slowDown: 40, strongWarning: 75, multiplier: 5 },
  );
  assert.equal(invalid.valid, false);
  assert.deepEqual(invalid.saved, []);
  assert.match(invalid.explanation, /Correct the settings/);
  assert.match(invalid.problems[0], /lower than slow down/);
});

test("multiplier explanation respects displays that were already distinct", () => {
  const examples = [
    {
      name: "600 tokens",
      input: {
        items: [{ kind: "tool", tokens: 600, loaded: true }],
        totalContext: 100_000,
      },
    },
    {
      name: "1,000 tokens",
      input: {
        items: [{ kind: "tool", tokens: 1_000, loaded: true }],
        totalContext: 100_000,
      },
    },
  ];
  const result = compareScoreSettingsRoundingCollision(
    examples,
    DEFAULT_SCORE_SETTINGS,
    { ...DEFAULT_SCORE_SETTINGS, multiplier: 10 },
  );

  assert.equal(result.savedShareDisplay, false);
  assert.equal(result.proposedShareDisplay, false);
  assert.equal(result.multiplierSeparatesDisplay, false);
  const html = renderPage({
    title: "Distinct displays",
    body: [
      scoreSettingsRoundingCollisionSection(examples, DEFAULT_SCORE_SETTINGS, {
        ...DEFAULT_SCORE_SETTINGS,
        multiplier: 10,
      }),
    ],
    announcement: null,
  });
  assert.match(html, /already distinct and remain distinct/);
  assert.doesNotMatch(html, /does not separate|stay together/);
});

test("picker preview states the collision and has no settings write controls", () => {
  const section = scoreSettingsRoundingCollisionSection(
    collision,
    DEFAULT_SCORE_SETTINGS,
    DEFAULT_SCORE_SETTINGS,
  );
  const html = renderPage({
    title: "Collision preview",
    body: [section],
    announcement: null,
  });

  assert.match(html, /no precise threshold between identical displayed values/);
  assert.match(html, /count share 1; space share 3/);
  assert.match(html, /does not save settings/);
  assert.doesNotMatch(html, /<form|<button|type="submit"/);
});
