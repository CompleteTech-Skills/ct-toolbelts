import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import { settingsWindowCrossover } from "../packages/picker/src/settings-window-crossover.ts";

const load = {
  items: [
    { kind: "tool", tokens: 900, loaded: true },
    { kind: "skill", tokens: 600, loaded: true },
    { kind: "tool", tokens: 300, loaded: true },
  ],
  residentTokens: 2_000,
  residentCount: 2,
};

test("finds finite integer crossovers and proves the smaller window still warns", () => {
  const result = settingsWindowCrossover(load, DEFAULT_SCORE_SETTINGS, {
    ...DEFAULT_SCORE_SETTINGS,
    warning: 20,
    slowDown: 42.5,
    strongWarning: 67.5,
  });

  assert.equal(result.valid, true);
  assert.equal(result.readOnly, true);
  for (const row of result.thresholds) {
    for (const side of [row.saved, row.proposed]) {
      assert.equal(side.status, "finite");
      assert.ok(side.totalWindow > side.previousTotalWindow);
      assert.equal(
        side.previousScore?.level === null
          ? "unknown"
          : side.previousScore?.level,
        row.level,
      );
      assert.deepEqual(
        side.score.level,
        {
          warning: "good",
          "slow-down": "warning",
          "strong-warning": "slow-down",
        }[row.level],
      );
      assert.ok(side.freeSpace >= 0);
      assert.equal(side.score.contextCapacity, side.totalWindow);
      assert.equal(
        side.previousScore?.contextCapacity,
        side.previousTotalWindow,
      );
      assert.equal(
        side.freeSpaceScore.contextCapacity,
        side.freeSpace + load.residentTokens,
      );
      assert.equal(
        side.previousFreeSpaceScore?.contextCapacity,
        side.previousFreeSpace === null
          ? null
          : side.previousFreeSpace + load.residentTokens,
      );
      assert.equal(side.previousFreeSpaceScore?.level, row.level);
    }
  }
});

test("searches through the largest safe integer for large finite crossovers", () => {
  const result = settingsWindowCrossover(
    {
      items: [{ kind: "tool", tokens: 600_000_000_000_000, loaded: true }],
    },
    DEFAULT_SCORE_SETTINGS,
    DEFAULT_SCORE_SETTINGS,
  );

  assert.equal(result.valid, true);
  if (!result.valid) return;
  const warning = result.thresholds.find(({ key }) => key === "warning");
  assert.ok(warning);
  assert.equal(warning.saved.status, "finite");
  if (warning.saved.status !== "finite") return;
  assert.equal(warning.saved.totalWindow, 6_134_969_325_153_375);
  assert.equal(warning.saved.previousTotalWindow, 6_134_969_325_153_374);
  assert.equal(warning.saved.score.display, "24.9");
  assert.equal(warning.saved.previousScore.display, "25");
});

test("explains the resident tokens included in free-space crossovers", () => {
  for (const [unlistedTokens, listedTokens, expectedResidentTokens] of [
    [0, 900, 900],
    [1_000, 500, 1_500],
  ]) {
    const result = settingsWindowCrossover(
      {
        items: [
          {
            kind: "tool",
            tokens: listedTokens,
            loaded: true,
            resident: true,
          },
          { kind: "tool", tokens: 900, loaded: true },
        ],
        ...(unlistedTokens > 0
          ? { residentTokens: unlistedTokens, residentCount: 1 }
          : {}),
      },
      DEFAULT_SCORE_SETTINGS,
      DEFAULT_SCORE_SETTINGS,
    );

    assert.equal(result.valid, true);
    if (!result.valid) continue;
    assert.match(
      result.explanation,
      new RegExp(`with ${expectedResidentTokens} resident tokens`),
    );
    for (const row of result.thresholds) {
      for (const side of [row.saved, row.proposed]) {
        assert.equal(side.status, "finite");
        assert.equal(
          side.freeSpaceScore.contextCapacity - side.freeSpace,
          expectedResidentTokens,
        );
      }
    }
  }
});

test("labels count-only unavoidable thresholds and checks a zero-free crossover", () => {
  const result = settingsWindowCrossover(
    {
      items: [{ kind: "tool", tokens: 0, loaded: true }],
      residentTokens: 10,
      residentCount: 1,
    },
    { warning: 0.5, slowDown: 1, strongWarning: 1.5, multiplier: 1 },
    { warning: 1.1, slowDown: 3, strongWarning: 4, multiplier: 0.00095 },
  );

  assert.equal(result.valid, true);
  assert.deepEqual(
    result.thresholds.map(({ saved }) => saved.status),
    ["unavoidable", "unavoidable", "finite"],
  );
  assert.equal(result.thresholds[0].proposed.status, "finite");
  assert.equal(result.thresholds[1].proposed.status, "finite");
  assert.equal(result.thresholds[2].proposed.status, "finite");
  if (result.thresholds[1].proposed.status === "finite") {
    assert.equal(result.thresholds[1].proposed.totalWindow, 1);
    assert.equal(
      result.thresholds[1].proposed.previousScore?.display,
      "unknown",
    );
  }
  if (result.thresholds[0].proposed.status === "finite") {
    assert.equal(result.thresholds[0].proposed.freeSpace, 0);
    assert.equal(result.thresholds[0].proposed.previousFreeSpace, null);
    assert.equal(result.thresholds[0].proposed.previousFreeSpaceScore, null);
  }
});

test("uses restored defaults, multiplier-only drafts, and rejects out-of-order drafts", () => {
  const defaults = settingsWindowCrossover(load, DEFAULT_SCORE_SETTINGS, {
    warning: 20,
    slowDown: 40,
    strongWarning: 60,
    multiplier: 5,
  });
  const restored = settingsWindowCrossover(load, DEFAULT_SCORE_SETTINGS, {
    ...DEFAULT_SCORE_SETTINGS,
  });
  const multiplierOnly = settingsWindowCrossover(load, DEFAULT_SCORE_SETTINGS, {
    ...DEFAULT_SCORE_SETTINGS,
    multiplier: 7.5,
  });
  const invalid = settingsWindowCrossover(load, DEFAULT_SCORE_SETTINGS, {
    warning: 50,
    slowDown: 40,
    strongWarning: 75,
    multiplier: 5,
  });

  assert.equal(defaults.valid, true);
  assert.equal(restored.valid, true);
  assert.deepEqual(
    restored.valid && restored.thresholds.map(({ proposed }) => proposed),
    restored.valid && restored.thresholds.map(({ saved }) => saved),
  );
  assert.equal(multiplierOnly.valid, true);
  assert.notDeepEqual(
    multiplierOnly.valid &&
      multiplierOnly.thresholds.map(({ proposed }) => proposed.totalWindow),
    restored.valid &&
      restored.thresholds.map(({ proposed }) => proposed.totalWindow),
  );
  assert.equal(invalid.valid, false);
  assert.match(invalid.problems[0], /lower than slow down/);
});
