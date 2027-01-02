import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SCORE_SETTINGS,
  scoreWithSettings,
} from "../packages/core/src/score-settings.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  scoreSettingsConfirmationImpact,
  scoreSettingsConfirmationImpactSection,
} from "../packages/picker/src/score-settings-confirmation-impact.ts";
import {
  createPartialDefaultsEditor,
  previewPartialDefaultsReset,
} from "../packages/picker/src/score-settings-partial-defaults.ts";
import {
  describeScore,
  mayLoad,
} from "../packages/picker/src/score-warning.ts";

function tools(count, tokens) {
  return Array.from({ length: count }, () => ({
    kind: "tool",
    tokens,
    loaded: true,
  }));
}

const DECISION_EXAMPLES = [
  {
    name: "20 tools of 900 tokens | 1M, at the start",
    input: { items: tools(20, 900), totalContext: 1_000_000 },
    defaultDisplay: "14.5",
    defaultLevel: "good",
  },
  {
    name: "20 tools of 300 tokens | 200K, at the start",
    input: { items: tools(20, 300), totalContext: 200_000 },
    defaultDisplay: "17.5",
    defaultLevel: "good",
  },
  {
    name: "20 tools of 900 tokens | 200K, at the start",
    input: { items: tools(20, 900), totalContext: 200_000 },
    defaultDisplay: "32.5",
    defaultLevel: "warning",
  },
  {
    name: "20 tools of 300 tokens | 32K, at the start",
    input: { items: tools(20, 300), totalContext: 32_000 },
    defaultDisplay: "56.9",
    defaultLevel: "slow-down",
  },
  {
    name: "20 tools of 900 tokens | 60K free, later in a session",
    input: { items: tools(20, 900), freeContext: 60_000 },
    defaultDisplay: "85",
    defaultLevel: "strong-warning",
  },
];

function createMemoryStore(initial) {
  let content = JSON.stringify(initial);
  let writes = 0;
  return {
    file: {
      async read() {
        return content;
      },
      async replace(text) {
        writes += 1;
        content = text;
      },
    },
    get writes() {
      return writes;
    },
    parsed() {
      return JSON.parse(content);
    },
  };
}

function toDraft(settings) {
  return Object.fromEntries(
    Object.entries(settings).map(([key, value]) => [key, [String(value)]]),
  );
}

function assertMatchesIndependentScoring(
  impact,
  savedSettings,
  proposedSettings,
) {
  assert.equal(impact.valid, true);
  assert.deepEqual(impact.savedSettings, savedSettings);
  assert.deepEqual(impact.proposedSettings, proposedSettings);

  for (const example of DECISION_EXAMPLES) {
    const row = impact.rows.find((item) => item.example === example.name);
    assert.ok(row, `Missing row for ${example.name}`);

    const expectedSaved = scoreWithSettings(example.input, savedSettings);
    const expectedProposed = scoreWithSettings(example.input, proposedSettings);

    assert.equal(row.saved.display, expectedSaved.display);
    assert.equal(row.saved.level, expectedSaved.level);
    assert.equal(row.proposed.display, expectedProposed.display);
    assert.equal(row.proposed.level, expectedProposed.level);

    const savedWaiting = describeScore(expectedSaved, {
      estimate: false,
      personPresent: false,
    });
    const savedClick = describeScore(expectedSaved, {
      estimate: false,
      personPresent: true,
    });
    const proposedWaiting = describeScore(expectedProposed, {
      estimate: false,
      personPresent: false,
    });
    const proposedClick = describeScore(expectedProposed, {
      estimate: false,
      personPresent: true,
    });

    assert.deepEqual(row.waiting, {
      saved: savedWaiting.confirm,
      proposed: proposedWaiting.confirm,
    });
    assert.deepEqual(row.click, {
      saved: savedClick.confirm,
      proposed: proposedClick.confirm,
    });

    assert.equal(
      mayLoad(proposedWaiting, true),
      expectedProposed.level !== "strong-warning",
    );
    assert.equal(
      mayLoad(proposedClick, false),
      expectedProposed.level !== "strong-warning",
    );
    assert.equal(mayLoad(proposedClick, true), true);

    const expectedImpact =
      savedWaiting.confirm === "none" && proposedWaiting.confirm !== "none"
        ? "starts"
        : savedWaiting.confirm !== "none" && proposedWaiting.confirm === "none"
          ? "stops"
          : "unchanged";
    assert.equal(row.impact, expectedImpact);
  }
}

test("partial resets cross confirmation outcomes in opposite directions, including threshold 56.9", () => {
  // Lower multiplier (4 < 5) pulls scores down, while lower strongWarning (56.9 < 75)
  // lowers the confirmation bar. Resetting each half alone moves confirmation in
  // opposite directions relative to the saved settings.
  const custom = {
    warning: 20,
    slowDown: 40,
    strongWarning: 56.9,
    multiplier: 4,
  };
  const draft = toDraft(custom);

  const multiplierPreview = previewPartialDefaultsReset(
    custom,
    draft,
    "multiplier",
  );
  assert.equal(multiplierPreview.check.ok, true);
  assert.deepEqual(multiplierPreview.restoredFields, ["multiplier"]);
  assert.deepEqual(multiplierPreview.untouchedFields, [
    "warning",
    "slowDown",
    "strongWarning",
  ]);
  const multiplierEffective = {
    ...custom,
    multiplier: DEFAULT_SCORE_SETTINGS.multiplier,
  };
  const multiplierImpact = scoreSettingsConfirmationImpact(
    custom,
    multiplierPreview.draft,
  );
  assertMatchesIndependentScoring(
    multiplierImpact,
    custom,
    multiplierEffective,
  );

  // Example 4 hits 56.9 exactly when multiplier returns to 5 while strongWarning stays 56.9.
  const ex4AfterMultiplierReset = multiplierImpact.rows.find(
    (row) => row.example === DECISION_EXAMPLES[3].name,
  );
  assert.equal(ex4AfterMultiplierReset?.saved.display, "47.5");
  assert.equal(ex4AfterMultiplierReset?.saved.level, "slow-down");
  assert.equal(ex4AfterMultiplierReset?.proposed.display, "56.9");
  assert.equal(ex4AfterMultiplierReset?.proposed.level, "strong-warning");
  assert.deepEqual(ex4AfterMultiplierReset?.waiting, {
    saved: "none",
    proposed: "waiting",
  });
  assert.deepEqual(ex4AfterMultiplierReset?.click, {
    saved: "none",
    proposed: "click",
  });
  assert.equal(ex4AfterMultiplierReset?.impact, "starts");

  const ex5AfterMultiplierReset = multiplierImpact.rows.find(
    (row) => row.example === DECISION_EXAMPLES[4].name,
  );
  assert.equal(ex5AfterMultiplierReset?.saved.display, "70");
  assert.equal(ex5AfterMultiplierReset?.proposed.display, "85");
  assert.equal(ex5AfterMultiplierReset?.impact, "unchanged");

  const levelsPreview = previewPartialDefaultsReset(custom, draft, "levels");
  assert.equal(levelsPreview.check.ok, true);
  assert.deepEqual(levelsPreview.restoredFields, [
    "warning",
    "slowDown",
    "strongWarning",
  ]);
  assert.deepEqual(levelsPreview.untouchedFields, ["multiplier"]);
  const levelsEffective = {
    warning: DEFAULT_SCORE_SETTINGS.warning,
    slowDown: DEFAULT_SCORE_SETTINGS.slowDown,
    strongWarning: DEFAULT_SCORE_SETTINGS.strongWarning,
    multiplier: custom.multiplier,
  };
  const levelsImpact = scoreSettingsConfirmationImpact(
    custom,
    levelsPreview.draft,
  );
  assertMatchesIndependentScoring(levelsImpact, custom, levelsEffective);

  // Example 4 drops from slow-down to warning (still no confirmation).
  const ex4AfterLevelsReset = levelsImpact.rows.find(
    (row) => row.example === DECISION_EXAMPLES[3].name,
  );
  assert.equal(ex4AfterLevelsReset?.saved.display, "47.5");
  assert.equal(ex4AfterLevelsReset?.proposed.display, "47.5");
  assert.equal(ex4AfterLevelsReset?.proposed.level, "warning");
  assert.equal(ex4AfterLevelsReset?.impact, "unchanged");

  // Example 5 stops confirming when strongWarning rises from 56.9 to 75 at multiplier 4.
  const ex5AfterLevelsReset = levelsImpact.rows.find(
    (row) => row.example === DECISION_EXAMPLES[4].name,
  );
  assert.equal(ex5AfterLevelsReset?.saved.display, "70");
  assert.equal(ex5AfterLevelsReset?.saved.level, "strong-warning");
  assert.equal(ex5AfterLevelsReset?.proposed.display, "70");
  assert.equal(ex5AfterLevelsReset?.proposed.level, "slow-down");
  assert.deepEqual(ex5AfterLevelsReset?.waiting, {
    saved: "waiting",
    proposed: "none",
  });
  assert.deepEqual(ex5AfterLevelsReset?.click, {
    saved: "click",
    proposed: "none",
  });
  assert.equal(ex5AfterLevelsReset?.impact, "stops");

  // Read-only impact sections show the exact confirmation transitions.
  const multHtml = renderNodes([
    scoreSettingsConfirmationImpactSection(custom, multiplierPreview.draft),
  ]);
  assert.match(multHtml, /56\.9 — Strong warning/);
  assert.match(multHtml, /Starts confirmation/);
  assert.doesNotMatch(multHtml, /<form|<button|type="submit"/);

  const levelsHtml = renderNodes([
    scoreSettingsConfirmationImpactSection(custom, levelsPreview.draft),
  ]);
  assert.match(levelsHtml, /70 — Slow down/);
  assert.match(levelsHtml, /Stops confirmation/);
  assert.doesNotMatch(levelsHtml, /<form|<button|type="submit"/);
});

test("multiplier reset with non-ascending pending limits exposes problems without committing", async () => {
  const custom = {
    warning: 20,
    slowDown: 40,
    strongWarning: 56.9,
    multiplier: 4,
  };
  const store = createMemoryStore(custom);
  const editor = createPartialDefaultsEditor(store.file);

  await editor.open();
  const pendingInvalidLimits = {
    warning: ["56.9"],
    slowDown: ["56.9"],
    strongWarning: ["40"],
    multiplier: ["4"],
  };

  const preview = previewPartialDefaultsReset(
    custom,
    pendingInvalidLimits,
    "multiplier",
  );
  assert.equal(preview.check.ok, false);
  const impact = scoreSettingsConfirmationImpact(custom, preview.draft);
  assert.equal(impact.valid, false);
  assert.deepEqual(impact.rows, []);
  assert.ok(
    impact.problems.includes(
      "Warning limit must be lower than slow down limit.",
    ),
  );
  assert.ok(
    impact.problems.includes(
      "Slow down limit must be lower than strong warning limit.",
    ),
  );

  const resetState = await editor.handle({
    action: ["restore-default-multiplier"],
    ...pendingInvalidLimits,
  });
  assert.equal(store.writes, 0);
  assert.deepEqual(store.parsed(), custom);
  assert.equal(resetState.dirty, true);
  assert.deepEqual(resetState.restoredFields, ["multiplier"]);
  assert.deepEqual(resetState.draft, {
    warning: ["56.9"],
    slowDown: ["56.9"],
    strongWarning: ["40"],
    multiplier: ["5"],
  });
  assert.ok(
    resetState.problems.includes(
      "Warning limit must be lower than slow down limit.",
    ),
  );
  assert.ok(
    resetState.problems.includes(
      "Slow down limit must be lower than strong warning limit.",
    ),
  );

  const alertHtml = renderNodes(resetState.view.body);
  assert.match(alertHtml, /role="alert"/);
  assert.match(alertHtml, /Warning limit must be lower than slow down limit\./);

  const refusedSave = await editor.handle({ action: ["save-levels"] });
  assert.equal(store.writes, 0);
  assert.deepEqual(store.parsed(), custom);
  assert.deepEqual(refusedSave.draft, resetState.draft);
  assert.deepEqual(refusedSave.problems, resetState.problems);
});

test("complete reset restores default outcomes for all five decision examples", async () => {
  const custom = {
    warning: 20,
    slowDown: 40,
    strongWarning: 56.9,
    multiplier: 4,
  };
  const store = createMemoryStore(custom);
  const editor = createPartialDefaultsEditor(store.file);

  await editor.open();
  const multiplierOnly = await editor.handle({
    action: ["restore-default-multiplier"],
  });
  assert.equal(store.writes, 0);
  assert.equal(multiplierOnly.dirty, true);

  const fullReset = await editor.handle({ action: ["reset-levels"] });
  assert.equal(store.writes, 1);
  assert.deepEqual(store.parsed(), DEFAULT_SCORE_SETTINGS);
  assert.deepEqual(fullReset.saved, DEFAULT_SCORE_SETTINGS);
  assert.equal(fullReset.dirty, false);
  assert.deepEqual(fullReset.problems, []);
  assert.deepEqual(fullReset.restoredFields, [
    "warning",
    "slowDown",
    "strongWarning",
    "multiplier",
  ]);

  // Compare the restored settings against the partial multiplier-only draft.
  const impactFromPartial = scoreSettingsConfirmationImpact(
    { ...custom, multiplier: DEFAULT_SCORE_SETTINGS.multiplier },
    fullReset.draft,
  );
  assert.equal(impactFromPartial.valid, true);
  assert.deepEqual(impactFromPartial.proposedSettings, DEFAULT_SCORE_SETTINGS);

  for (const example of DECISION_EXAMPLES) {
    const row = impactFromPartial.rows.find(
      (item) => item.example === example.name,
    );
    assert.ok(row, `Missing row for ${example.name}`);
    assert.equal(row.proposed.display, example.defaultDisplay);
    assert.equal(row.proposed.level, example.defaultLevel);
  }

  // Example 4 stops confirming once strongWarning returns from 56.9 to 75.
  const ex4 = impactFromPartial.rows.find(
    (item) => item.example === DECISION_EXAMPLES[3].name,
  );
  assert.deepEqual(ex4?.waiting, { saved: "waiting", proposed: "none" });
  assert.deepEqual(ex4?.click, { saved: "click", proposed: "none" });
  assert.equal(ex4?.impact, "stops");

  // Example 5 remains strong-warning under defaults.
  const ex5 = impactFromPartial.rows.find(
    (item) => item.example === DECISION_EXAMPLES[4].name,
  );
  assert.deepEqual(ex5?.waiting, { saved: "waiting", proposed: "waiting" });
  assert.deepEqual(ex5?.click, { saved: "click", proposed: "click" });
  assert.equal(ex5?.impact, "unchanged");
});
