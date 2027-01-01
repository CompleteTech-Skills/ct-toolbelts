import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import {
  compareScoreSettingsImpactTable,
  scoreSettingsImpactTableSection,
} from "../packages/picker/src/score-settings-impact-table.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

function freezeSettings(settings) {
  return Object.freeze({ ...settings });
}

const UNKNOWN_EXAMPLE = "Context capacity unknown";
const FOURTH_EXAMPLE = "20 tools of 300 tokens | 32K, at the start";
const FIFTH_EXAMPLE = "20 tools of 900 tokens | 60K free, later in a session";

const REVERSAL_CASES = [
  {
    name: "asymmetric cutoff edits with same multiplier",
    a: freezeSettings(DEFAULT_SCORE_SETTINGS),
    b: freezeSettings({
      warning: 15,
      slowDown: 35,
      strongWarning: 86,
      multiplier: DEFAULT_SCORE_SETTINGS.multiplier,
    }),
  },
  {
    name: "multiplier change producing a level change on only one example",
    a: freezeSettings({
      warning: 25,
      slowDown: 50,
      strongWarning: 75,
      multiplier: 4.3,
    }),
    b: freezeSettings(DEFAULT_SCORE_SETTINGS),
  },
  {
    name: "adjacent tenth strong-warning cutoff near rounded fourth example (56.9 vs 57)",
    a: freezeSettings({
      warning: 25,
      slowDown: 50,
      strongWarning: 57,
      multiplier: 5,
    }),
    b: freezeSettings({
      warning: 25,
      slowDown: 50,
      strongWarning: 56.9,
      multiplier: 5,
    }),
  },
  {
    name: "adjacent tenth slow-down cutoff near rounded fourth example (56.9 vs 57)",
    a: freezeSettings({
      warning: 25,
      slowDown: 56.9,
      strongWarning: 75,
      multiplier: 5,
    }),
    b: freezeSettings({
      warning: 25,
      slowDown: 57,
      strongWarning: 75,
      multiplier: 5,
    }),
  },
  {
    name: "combined cutoff and multiplier change across multiple thresholds",
    a: freezeSettings(DEFAULT_SCORE_SETTINGS),
    b: freezeSettings({
      warning: 20,
      slowDown: 40,
      strongWarning: 70,
      multiplier: 10,
    }),
  },
];

test("reversing valid score settings comparisons preserves examples and reverses effects", async (t) => {
  const defaultSnapshot = structuredClone(DEFAULT_SCORE_SETTINGS);

  for (const { name, a, b } of REVERSAL_CASES) {
    await t.test(name, () => {
      const aSnapshot = structuredClone(a);
      const bSnapshot = structuredClone(b);

      const forward = compareScoreSettingsImpactTable(a, b);
      const reverse = compareScoreSettingsImpactTable(b, a);

      assert.equal(forward.valid, true);
      assert.equal(reverse.valid, true);
      assert.equal(forward.readOnly, true);
      assert.equal(reverse.readOnly, true);
      assert.deepEqual(forward.problems, []);
      assert.deepEqual(reverse.problems, []);

      assert.deepEqual(forward.currentSettings, aSnapshot);
      assert.deepEqual(forward.draftSettings, bSnapshot);
      assert.deepEqual(reverse.currentSettings, bSnapshot);
      assert.deepEqual(reverse.draftSettings, aSnapshot);

      assert.equal(forward.rows.length, 6);
      assert.equal(reverse.rows.length, 6);

      for (let i = 0; i < forward.rows.length; i += 1) {
        const fwd = forward.rows[i];
        const rev = reverse.rows[i];

        assert.equal(fwd.example, rev.example);
        assert.deepEqual(fwd.current, rev.draft);
        assert.deepEqual(fwd.draft, rev.current);

        assert.equal(fwd.levelChanged, rev.levelChanged);
        assert.equal(fwd.onlyLevelChanged, rev.onlyLevelChanged);

        const fwdEntersStrong =
          fwd.draft.level === "strong-warning" &&
          fwd.current.level !== "strong-warning";
        const revEntersStrong =
          rev.draft.level === "strong-warning" &&
          rev.current.level !== "strong-warning";
        assert.equal(fwd.newConfirmationRequired, fwdEntersStrong);
        assert.equal(rev.newConfirmationRequired, revEntersStrong);
        assert.equal(
          fwd.newConfirmationRequired && rev.newConfirmationRequired,
          false,
        );
        assert.equal(
          fwd.newConfirmationRequired || rev.newConfirmationRequired,
          (fwd.current.level === "strong-warning") !==
            (fwd.draft.level === "strong-warning"),
        );
      }

      assert.deepEqual(a, aSnapshot);
      assert.deepEqual(b, bSnapshot);
    });
  }

  assert.deepEqual(DEFAULT_SCORE_SETTINGS, defaultSnapshot);
  assert.equal(Object.isFrozen(DEFAULT_SCORE_SETTINGS), true);
});

test("multiplier change changes the level on only the fifth example and reverses confirmation", () => {
  const lower = freezeSettings({
    warning: 25,
    slowDown: 50,
    strongWarning: 75,
    multiplier: 4.3,
  });
  const higher = freezeSettings(DEFAULT_SCORE_SETTINGS);

  const entering = compareScoreSettingsImpactTable(lower, higher);
  const leaving = compareScoreSettingsImpactTable(higher, lower);

  assert.equal(entering.valid, true);
  assert.equal(leaving.valid, true);

  const enteringChanged = entering.rows.filter((row) => row.levelChanged);
  const leavingChanged = leaving.rows.filter((row) => row.levelChanged);

  assert.deepEqual(
    enteringChanged.map((row) => row.example),
    [FIFTH_EXAMPLE],
  );
  assert.deepEqual(
    leavingChanged.map((row) => row.example),
    [FIFTH_EXAMPLE],
  );
  assert.equal(enteringChanged[0].current.level, "slow-down");
  assert.equal(enteringChanged[0].draft.level, "strong-warning");
  assert.equal(enteringChanged[0].onlyLevelChanged, false);
  assert.equal(leavingChanged[0].onlyLevelChanged, false);
  assert.equal(enteringChanged[0].newConfirmationRequired, true);
  assert.equal(leavingChanged[0].newConfirmationRequired, false);
});

test("adjacent tenth near the rounded fourth example (56.9) flips only the level symmetrically", () => {
  const above = freezeSettings({
    warning: 25,
    slowDown: 50,
    strongWarning: 57,
    multiplier: 5,
  });
  const equal = freezeSettings({
    warning: 25,
    slowDown: 50,
    strongWarning: 56.9,
    multiplier: 5,
  });

  const entering = compareScoreSettingsImpactTable(above, equal);
  const leaving = compareScoreSettingsImpactTable(equal, above);

  assert.equal(entering.valid, true);
  assert.equal(leaving.valid, true);

  const fwdRow = entering.rows.find((row) => row.example === FOURTH_EXAMPLE);
  const revRow = leaving.rows.find((row) => row.example === FOURTH_EXAMPLE);
  assert.ok(fwdRow);
  assert.ok(revRow);

  assert.equal(fwdRow.current.display, "56.9");
  assert.equal(fwdRow.draft.display, "56.9");
  assert.equal(fwdRow.current.level, "slow-down");
  assert.equal(fwdRow.draft.level, "strong-warning");
  assert.equal(fwdRow.onlyLevelChanged, true);
  assert.equal(revRow.onlyLevelChanged, true);
  assert.equal(fwdRow.newConfirmationRequired, true);
  assert.equal(revRow.newConfirmationRequired, false);

  assert.equal(revRow.current.level, "strong-warning");
  assert.equal(revRow.draft.level, "slow-down");
});

test("unknown capacity row stays unknown with no level or confirmation change in either direction", () => {
  for (const { a, b } of REVERSAL_CASES) {
    const forward = compareScoreSettingsImpactTable(a, b);
    const reverse = compareScoreSettingsImpactTable(b, a);
    assert.equal(forward.valid, true);
    assert.equal(reverse.valid, true);

    const fwdUnknown = forward.rows.find(
      (row) => row.example === UNKNOWN_EXAMPLE,
    );
    const revUnknown = reverse.rows.find(
      (row) => row.example === UNKNOWN_EXAMPLE,
    );
    assert.ok(fwdUnknown);
    assert.ok(revUnknown);

    for (const row of [fwdUnknown, revUnknown]) {
      assert.equal(row.current.display, "unknown");
      assert.equal(row.draft.display, "unknown");
      assert.equal(row.current.level, null);
      assert.equal(row.draft.level, null);
      assert.equal(row.current.contextCapacity, null);
      assert.equal(row.draft.contextCapacity, null);
      assert.equal(row.current.percentUsed, null);
      assert.equal(row.draft.percentUsed, null);
      assert.equal(row.current.rawScore, null);
      assert.equal(row.draft.rawScore, null);
      assert.equal(row.levelChanged, false);
      assert.equal(row.onlyLevelChanged, false);
      assert.equal(row.newConfirmationRequired, false);
    }
  }
});

test("rendered table reverses confirmation and score-level columns without saving", () => {
  const above = freezeSettings({
    warning: 25,
    slowDown: 50,
    strongWarning: 57,
    multiplier: 5,
  });
  const equal = freezeSettings({
    warning: 25,
    slowDown: 50,
    strongWarning: 56.9,
    multiplier: 5,
  });

  const enteringHtml = renderPage({
    title: "Entering strong warning",
    body: [scoreSettingsImpactTableSection(above, equal)],
    announcement: null,
  });
  const leavingHtml = renderPage({
    title: "Leaving strong warning",
    body: [scoreSettingsImpactTableSection(equal, above)],
    announcement: null,
  });

  assert.match(enteringHtml, /Score settings impact comparison/);
  assert.match(enteringHtml, /Confirmation newly required/);
  assert.match(
    enteringHtml,
    /56\.9 — Slow down<\/td><td>56\.9 — Strong warning/,
  );
  assert.match(enteringHtml, /Unknown/);
  assert.match(enteringHtml, /read-only/i);

  assert.match(leavingHtml, /Score settings impact comparison/);
  assert.doesNotMatch(leavingHtml, /Confirmation newly required/);
  assert.match(leavingHtml, /Only the level changed/);
  assert.match(
    leavingHtml,
    /56\.9 — Strong warning<\/td><td>56\.9 — Slow down/,
  );
  assert.match(leavingHtml, /Unknown/);
  assert.match(leavingHtml, /read-only/i);
});

test("invalid drafts and reversed invalid current settings fail cleanly with no rows", async (t) => {
  const invalidInputs = [
    {
      name: "non-ascending cutoffs",
      value: freezeSettings({
        warning: 50,
        slowDown: 40,
        strongWarning: 75,
        multiplier: 5,
      }),
      pattern: /Warning limit must be lower/,
    },
    {
      name: "more than one decimal place on cutoff",
      value: freezeSettings({
        warning: 25,
        slowDown: 50,
        strongWarning: 56.85,
        multiplier: 5,
      }),
      pattern: /at most one decimal place/,
    },
    {
      name: "non-positive multiplier",
      value: freezeSettings({
        warning: 25,
        slowDown: 50,
        strongWarning: 75,
        multiplier: 0,
      }),
      pattern: /Multiplier must be a finite number above 0/,
    },
    {
      name: "unexpected property",
      value: Object.freeze({ ...DEFAULT_SCORE_SETTINGS, save: true }),
      pattern: /Unknown setting: save/,
    },
  ];

  for (const { name, value, pattern } of invalidInputs) {
    await t.test(name, () => {
      const asDraft = compareScoreSettingsImpactTable(
        DEFAULT_SCORE_SETTINGS,
        value,
      );
      assert.equal(asDraft.valid, false);
      assert.equal(asDraft.readOnly, true);
      assert.deepEqual(asDraft.rows, []);
      assert.ok(
        asDraft.problems.some((problem) =>
          problem.startsWith("Draft settings: "),
        ),
      );
      assert.match(asDraft.problems.join(" "), pattern);

      const asCurrent = compareScoreSettingsImpactTable(
        value,
        DEFAULT_SCORE_SETTINGS,
      );
      assert.equal(asCurrent.valid, false);
      assert.equal(asCurrent.readOnly, true);
      assert.deepEqual(asCurrent.rows, []);
      assert.ok(
        asCurrent.problems.some((problem) =>
          problem.startsWith("Current settings: "),
        ),
      );
      assert.match(asCurrent.problems.join(" "), pattern);

      const html = renderPage({
        title: "Invalid draft",
        body: [scoreSettingsImpactTableSection(DEFAULT_SCORE_SETTINGS, value)],
        announcement: null,
      });
      assert.match(html, /role="alert"/);
      assert.match(html, /Draft settings:/);
      assert.doesNotMatch(html, /<table/);
    });
  }
});
