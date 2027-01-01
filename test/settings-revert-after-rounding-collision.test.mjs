import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SCORE_SETTINGS,
  checkScoreSettings,
  openScoreSettings,
  scoreWithSettings,
} from "../packages/core/src/score-settings.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { createScorePreferencesFlow } from "../packages/picker/src/score-preferences-flow.ts";
import {
  compareScoreSettingsRoundingCollision,
  scoreSettingsRoundingCollisionSection,
} from "../packages/picker/src/score-settings-rounding-collision.ts";
import {
  explainScoreSettingsRounding,
  scoreSettingsRoundingExplanationSection,
} from "../packages/picker/src/score-settings-rounding-explanation.ts";
import {
  scoreSettingsRevertReview,
  scoreSettingsRevertReviewSection,
} from "../packages/picker/src/score-settings-revert-review.ts";
import {
  describeScore,
  mayLoad,
} from "../packages/picker/src/score-warning.ts";

const CUSTOM_COLLISION_SETTINGS = {
  warning: 80.3,
  slowDown: 80.4,
  strongWarning: 80.5,
  multiplier: 10,
};

const ADJACENT_THRESHOLD_SETTINGS = {
  warning: 32.3,
  slowDown: 32.4,
  strongWarning: 32.5,
  multiplier: 5,
};

const COUNT_HEAVY_LOAD = {
  name: "Many items with smaller space share",
  input: {
    items: [
      ...Array.from({ length: 139 }, () => ({
        kind: "tool",
        tokens: 15,
        loaded: true,
      })),
      { kind: "skill", tokens: 5, loaded: true },
    ],
    totalContext: 100_000,
  },
};

const SPACE_HEAVY_LOAD = {
  name: "Fewer items with larger space share",
  input: {
    items: [
      ...Array.from({ length: 19 }, () => ({
        kind: "tool",
        tokens: 705,
        loaded: true,
      })),
      { kind: "tool", tokens: 713, loaded: true },
    ],
    totalContext: 100_000,
  },
};

const COLLISION_PAIR = [COUNT_HEAVY_LOAD, SPACE_HEAVY_LOAD];

const SAME_DISPLAY_THRESHOLD_LOAD = {
  items: Array.from({ length: 20 }, () => ({
    kind: "tool",
    tokens: 900,
    loaded: true,
  })),
  totalContext: 200_000,
};

const SAME_DISPLAY_FULL_RESET_LOAD = {
  items: Array.from({ length: 100 }, () => ({
    kind: "tool",
    tokens: 1,
    loaded: true,
  })),
  totalContext: 2_000_000,
};

function memoryFile(initial = undefined) {
  let content = initial;
  let readCount = 0;
  const writes = [];
  return {
    get content() {
      return content;
    },
    get readCount() {
      return readCount;
    },
    get writes() {
      return [...writes];
    },
    async read() {
      readCount += 1;
      return content;
    },
    async replace(text) {
      writes.push(text);
      content = text;
    },
  };
}

function formValues(settings) {
  return Object.fromEntries(
    Object.entries(settings).map(([key, value]) => [key, [String(value)]]),
  );
}

function assertReviewMatchesActual(review, loadInput, savedSettings, options) {
  assert.equal(review.valid, true);
  const actualCurrentScore = scoreWithSettings(loadInput, savedSettings);
  const actualCurrentWarning = describeScore(actualCurrentScore, options);
  const actualRestoredScore = scoreWithSettings(
    loadInput,
    DEFAULT_SCORE_SETTINGS,
  );
  const actualRestoredWarning = describeScore(actualRestoredScore, options);

  assert.deepEqual(review.current.score, actualCurrentScore);
  assert.deepEqual(review.current.warning, actualCurrentWarning);
  assert.deepEqual(review.restored.score, actualRestoredScore);
  assert.deepEqual(review.restored.warning, actualRestoredWarning);
  assert.equal(
    review.scoreChanged,
    actualCurrentScore.display !== actualRestoredScore.display ||
      actualCurrentScore.level !== actualRestoredScore.level,
  );
  assert.equal(
    review.confirmationChanged,
    actualCurrentWarning.confirm !== actualRestoredWarning.confirm,
  );
}

test("full default restoration separates a custom-multiplier rounding collision with adjacent one-tenth thresholds", async (t) => {
  for (const viewer of [
    { name: "person present", personPresent: true, strongConfirm: "click" },
    { name: "person absent", personPresent: false, strongConfirm: "waiting" },
  ]) {
    await t.test(viewer.name, async () => {
      const options = {
        estimate: false,
        personPresent: viewer.personPresent,
      };
      const file = memoryFile();
      const store = openScoreSettings(file);

      assert.deepEqual(checkScoreSettings(CUSTOM_COLLISION_SETTINGS), {
        ok: true,
        settings: CUSTOM_COLLISION_SETTINGS,
      });

      const savedResult = await store.save(CUSTOM_COLLISION_SETTINGS);
      assert.deepEqual(savedResult, {
        ok: true,
        settings: CUSTOM_COLLISION_SETTINGS,
      });
      assert.equal(file.writes.length, 1);
      assert.equal(
        file.content,
        `${JSON.stringify(CUSTOM_COLLISION_SETTINGS, null, 2)}\n`,
      );

      const reopenedBeforeReset = await openScoreSettings(file).read();
      assert.deepEqual(reopenedBeforeReset, {
        settings: CUSTOM_COLLISION_SETTINGS,
        problem: null,
      });

      const rounding = explainScoreSettingsRounding(
        reopenedBeforeReset.settings,
      );
      assert.equal(rounding.valid, true);
      assert.equal(rounding.readOnly, true);
      assert.deepEqual(
        rounding.cutoffs.map(({ key, cutoff, examples }) => [
          key,
          cutoff,
          examples.map(({ display, label }) => [display, label]),
        ]),
        [
          [
            "warning",
            80.3,
            [
              ["80.2", "good"],
              ["80.3", "warning"],
              ["80.4", "slow-down"],
            ],
          ],
          [
            "slowDown",
            80.4,
            [
              ["80.3", "warning"],
              ["80.4", "slow-down"],
              ["80.5", "strong-warning"],
            ],
          ],
          [
            "strongWarning",
            80.5,
            [
              ["80.4", "slow-down"],
              ["80.5", "strong-warning"],
              ["80.6", "strong-warning"],
            ],
          ],
        ],
      );

      const collision = compareScoreSettingsRoundingCollision(
        COLLISION_PAIR,
        reopenedBeforeReset.settings,
        DEFAULT_SCORE_SETTINGS,
      );
      assert.equal(collision.valid, true);
      assert.equal(collision.readOnly, true);
      assert.equal(collision.savedShareDisplay, true);
      assert.equal(collision.proposedShareDisplay, false);
      assert.equal(collision.multiplierChanged, true);
      assert.equal(collision.multiplierSeparatesDisplay, true);
      assert.notEqual(
        collision.saved[0].score.rawScore,
        collision.saved[1].score.rawScore,
      );
      assert.ok(Math.abs(collision.saved[0].score.rawScore - 80.45) < 1e-12);
      assert.ok(Math.abs(collision.saved[1].score.rawScore - 80.54) < 1e-12);
      assert.deepEqual(
        collision.saved.map(({ countShare, spaceShare, score }) => [
          countShare,
          Number(spaceShare.toFixed(4)),
          score.display,
          score.level,
        ]),
        [
          [70, 10.45, "80.5", "strong-warning"],
          [10, 70.54, "80.5", "strong-warning"],
        ],
      );
      assert.deepEqual(
        collision.proposed.map(({ score }) => [score.display, score.level]),
        [
          ["75.2", "strong-warning"],
          ["45.3", "warning"],
        ],
      );

      const collisionHtml = renderPage({
        title: "Rounding collision before reset",
        body: [
          scoreSettingsRoundingExplanationSection(reopenedBeforeReset.settings),
          scoreSettingsRoundingCollisionSection(
            COLLISION_PAIR,
            reopenedBeforeReset.settings,
            DEFAULT_SCORE_SETTINGS,
          ),
        ],
        announcement: null,
      });
      assert.match(
        collisionHtml,
        /Both loads round to the same displayed score under saved settings\./,
      );
      assert.match(
        collisionHtml,
        /The proposed multiplier separates the displayed scores\./,
      );
      assert.doesNotMatch(collisionHtml, /<form|<button|type="submit"/);

      const countReview = scoreSettingsRevertReview(
        reopenedBeforeReset.settings,
        COUNT_HEAVY_LOAD.input,
        options,
      );
      const spaceReview = scoreSettingsRevertReview(
        reopenedBeforeReset.settings,
        SPACE_HEAVY_LOAD.input,
        options,
      );

      assertReviewMatchesActual(
        countReview,
        COUNT_HEAVY_LOAD.input,
        reopenedBeforeReset.settings,
        options,
      );
      assertReviewMatchesActual(
        spaceReview,
        SPACE_HEAVY_LOAD.input,
        reopenedBeforeReset.settings,
        options,
      );

      for (const review of [countReview, spaceReview]) {
        assert.equal(review.alreadyDefault, false);
        assert.deepEqual(review.changedFields, [
          "warning",
          "slowDown",
          "strongWarning",
          "multiplier",
        ]);
        assert.deepEqual(
          review.settings.map(({ key, saved, restored, changed }) => [
            key,
            saved,
            restored,
            changed,
          ]),
          [
            ["warning", 80.3, 25, true],
            ["slowDown", 80.4, 50, true],
            ["strongWarning", 80.5, 75, true],
            ["multiplier", 10, 5, true],
          ],
        );
      }

      assert.equal(countReview.current.score.display, "80.5");
      assert.equal(countReview.restored.score.display, "75.2");
      assert.equal(countReview.current.warning.level, "strong-warning");
      assert.equal(countReview.restored.warning.level, "strong-warning");
      assert.equal(countReview.current.warning.confirm, viewer.strongConfirm);
      assert.equal(countReview.restored.warning.confirm, viewer.strongConfirm);
      assert.equal(countReview.scoreChanged, true);
      assert.equal(countReview.confirmationChanged, false);
      assert.equal(mayLoad(countReview.current.warning, false), false);
      assert.equal(
        mayLoad(countReview.current.warning, true),
        viewer.personPresent,
      );
      assert.equal(mayLoad(countReview.restored.warning, false), false);
      assert.equal(
        mayLoad(countReview.restored.warning, true),
        viewer.personPresent,
      );

      assert.equal(spaceReview.current.score.display, "80.5");
      assert.equal(spaceReview.restored.score.display, "45.3");
      assert.equal(spaceReview.current.warning.level, "strong-warning");
      assert.equal(spaceReview.restored.warning.level, "warning");
      assert.equal(spaceReview.current.warning.confirm, viewer.strongConfirm);
      assert.equal(spaceReview.restored.warning.confirm, "none");
      assert.equal(spaceReview.scoreChanged, true);
      assert.equal(spaceReview.confirmationChanged, true);
      assert.equal(mayLoad(spaceReview.current.warning, false), false);
      assert.equal(mayLoad(spaceReview.restored.warning, false), true);

      const countReviewHtml = renderPage({
        title: "Count-heavy revert review",
        body: [
          scoreSettingsRevertReviewSection(
            reopenedBeforeReset.settings,
            COUNT_HEAVY_LOAD.input,
            options,
          ),
        ],
        announcement: null,
      });
      assert.match(
        countReviewHtml,
        /The confirmation requirement stays the same\./,
      );
      assert.doesNotMatch(countReviewHtml, /<form|<button|type="submit"/);

      const spaceReviewHtml = renderPage({
        title: "Space-heavy revert review",
        body: [
          scoreSettingsRevertReviewSection(
            reopenedBeforeReset.settings,
            SPACE_HEAVY_LOAD.input,
            options,
          ),
        ],
        announcement: null,
      });
      assert.match(spaceReviewHtml, /The confirmation requirement changes\./);
      assert.doesNotMatch(spaceReviewHtml, /<form|<button|type="submit"/);

      // Read-only previews must not write to the simulated store.
      assert.equal(file.writes.length, 1);

      const countFlow = createScorePreferencesFlow({
        file,
        loadInput: COUNT_HEAVY_LOAD.input,
        ...options,
      });
      const spaceFlow = createScorePreferencesFlow({
        file,
        loadInput: SPACE_HEAVY_LOAD.input,
        ...options,
      });

      const currentCountState = await countFlow.open();
      const currentSpaceState = await spaceFlow.open();
      assert.deepEqual(currentCountState.score, countReview.current.score);
      assert.deepEqual(currentCountState.warning, countReview.current.warning);
      assert.deepEqual(currentSpaceState.score, spaceReview.current.score);
      assert.deepEqual(currentSpaceState.warning, spaceReview.current.warning);
      assert.equal(file.writes.length, 1);

      // Restore defaults through the preferences flow.
      const restoredSpaceState = await spaceFlow.handle({
        action: ["reset-levels"],
      });
      assert.deepEqual(restoredSpaceState.problems, []);
      assert.deepEqual(restoredSpaceState.settings, DEFAULT_SCORE_SETTINGS);
      assert.deepEqual(restoredSpaceState.score, spaceReview.restored.score);
      assert.deepEqual(
        restoredSpaceState.warning,
        spaceReview.restored.warning,
      );
      assert.deepEqual(
        restoredSpaceState.score,
        scoreWithSettings(SPACE_HEAVY_LOAD.input, restoredSpaceState.settings),
      );
      assert.deepEqual(
        countReview.restored.score,
        scoreWithSettings(COUNT_HEAVY_LOAD.input, restoredSpaceState.settings),
      );
      assert.equal(file.writes.length, 2);
      assert.equal(
        file.content,
        `${JSON.stringify(DEFAULT_SCORE_SETTINGS, null, 2)}\n`,
      );

      // Reopen the simulated store and verify both loads separate at defaults.
      const reopenedAfterReset = await openScoreSettings(file).read();
      assert.deepEqual(reopenedAfterReset, {
        settings: DEFAULT_SCORE_SETTINGS,
        problem: null,
      });

      const reopenedCountState = await createScorePreferencesFlow({
        file,
        loadInput: COUNT_HEAVY_LOAD.input,
        ...options,
      }).open();
      const reopenedSpaceState = await createScorePreferencesFlow({
        file,
        loadInput: SPACE_HEAVY_LOAD.input,
        ...options,
      }).open();

      assert.deepEqual(reopenedCountState.settings, DEFAULT_SCORE_SETTINGS);
      assert.deepEqual(reopenedCountState.score, countReview.restored.score);
      assert.deepEqual(
        reopenedCountState.warning,
        countReview.restored.warning,
      );
      assert.deepEqual(
        reopenedCountState.score,
        scoreWithSettings(COUNT_HEAVY_LOAD.input, reopenedAfterReset.settings),
      );

      assert.deepEqual(reopenedSpaceState.settings, DEFAULT_SCORE_SETTINGS);
      assert.deepEqual(reopenedSpaceState.score, spaceReview.restored.score);
      assert.deepEqual(
        reopenedSpaceState.warning,
        spaceReview.restored.warning,
      );
      assert.deepEqual(
        reopenedSpaceState.score,
        scoreWithSettings(SPACE_HEAVY_LOAD.input, reopenedAfterReset.settings),
      );

      assert.notEqual(
        reopenedCountState.score.display,
        reopenedSpaceState.score.display,
      );
      assert.notEqual(
        reopenedCountState.warning.level,
        reopenedSpaceState.warning.level,
      );
      assert.notEqual(
        reopenedCountState.warning.confirm,
        reopenedSpaceState.warning.confirm,
      );
      assert.equal(file.writes.length, 2);
    });
  }
});

test("same displayed score changes level after reset for adjacent one-tenth thresholds and full reset", async (t) => {
  await t.test(
    "adjacent one-tenth thresholds at default multiplier keep 32.5 while dropping strong warning and confirmation",
    async (st) => {
      for (const viewer of [
        { name: "person present", personPresent: true, strongConfirm: "click" },
        {
          name: "person absent",
          personPresent: false,
          strongConfirm: "waiting",
        },
      ]) {
        await st.test(viewer.name, async () => {
          const options = {
            estimate: true,
            personPresent: viewer.personPresent,
          };
          const file = memoryFile();
          const flow = createScorePreferencesFlow({
            file,
            loadInput: SAME_DISPLAY_THRESHOLD_LOAD,
            ...options,
          });

          const saved = await flow.handle({
            action: ["save-levels"],
            ...formValues(ADJACENT_THRESHOLD_SETTINGS),
          });
          assert.deepEqual(saved.problems, []);
          assert.deepEqual(saved.settings, ADJACENT_THRESHOLD_SETTINGS);
          assert.equal(file.writes.length, 1);

          const rounding = explainScoreSettingsRounding(saved.settings);
          assert.equal(rounding.valid, true);
          assert.deepEqual(
            rounding.cutoffs.map(({ cutoff, examples }) => [
              cutoff,
              examples[1].display,
              examples[1].label,
            ]),
            [
              [32.3, "32.3", "warning"],
              [32.4, "32.4", "slow-down"],
              [32.5, "32.5", "strong-warning"],
            ],
          );

          const review = scoreSettingsRevertReview(
            saved.settings,
            SAME_DISPLAY_THRESHOLD_LOAD,
            options,
          );
          assertReviewMatchesActual(
            review,
            SAME_DISPLAY_THRESHOLD_LOAD,
            saved.settings,
            options,
          );
          assert.equal(review.alreadyDefault, false);
          assert.deepEqual(review.changedFields, [
            "warning",
            "slowDown",
            "strongWarning",
          ]);
          assert.equal(review.current.score.display, "32.5");
          assert.equal(review.restored.score.display, "32.5");
          assert.equal(review.current.warning.level, "strong-warning");
          assert.equal(review.restored.warning.level, "warning");
          assert.equal(review.current.warning.confirm, viewer.strongConfirm);
          assert.equal(review.restored.warning.confirm, "none");
          assert.equal(review.scoreChanged, true);
          assert.equal(review.confirmationChanged, true);
          assert.deepEqual(saved.score, review.current.score);
          assert.deepEqual(saved.warning, review.current.warning);

          const restored = await flow.handle({ action: ["reset-levels"] });
          assert.deepEqual(restored.problems, []);
          assert.deepEqual(restored.settings, DEFAULT_SCORE_SETTINGS);
          assert.deepEqual(restored.score, review.restored.score);
          assert.deepEqual(restored.warning, review.restored.warning);
          assert.equal(file.writes.length, 2);

          const reopenedStore = await openScoreSettings(file).read();
          assert.deepEqual(reopenedStore, {
            settings: DEFAULT_SCORE_SETTINGS,
            problem: null,
          });
          const reopenedState = await createScorePreferencesFlow({
            file,
            loadInput: SAME_DISPLAY_THRESHOLD_LOAD,
            ...options,
          }).open();
          assert.deepEqual(reopenedState.score, review.restored.score);
          assert.deepEqual(reopenedState.warning, review.restored.warning);
          assert.equal(reopenedState.score.display, "32.5");
          assert.equal(reopenedState.warning.level, "warning");
          assert.equal(reopenedState.warning.confirm, "none");
          assert.equal(file.writes.length, 2);
        });
      }
    },
  );

  await t.test(
    "full four-field reset keeps displayed 50 while moving from good to slow-down",
    async () => {
      const options = { estimate: false, personPresent: true };
      const file = memoryFile();
      await openScoreSettings(file).save(CUSTOM_COLLISION_SETTINGS);
      assert.equal(file.writes.length, 1);

      const review = scoreSettingsRevertReview(
        CUSTOM_COLLISION_SETTINGS,
        SAME_DISPLAY_FULL_RESET_LOAD,
        options,
      );
      assertReviewMatchesActual(
        review,
        SAME_DISPLAY_FULL_RESET_LOAD,
        CUSTOM_COLLISION_SETTINGS,
        options,
      );
      assert.deepEqual(review.changedFields, [
        "warning",
        "slowDown",
        "strongWarning",
        "multiplier",
      ]);
      assert.notEqual(
        review.current.score.rawScore,
        review.restored.score.rawScore,
      );
      assert.equal(review.current.score.display, "50");
      assert.equal(review.restored.score.display, "50");
      assert.equal(review.current.warning.level, "good");
      assert.equal(review.restored.warning.level, "slow-down");
      assert.equal(review.current.warning.confirm, "none");
      assert.equal(review.restored.warning.confirm, "none");
      assert.equal(review.scoreChanged, true);
      assert.equal(review.confirmationChanged, false);

      const flow = createScorePreferencesFlow({
        file,
        loadInput: SAME_DISPLAY_FULL_RESET_LOAD,
        ...options,
      });
      const beforeReset = await flow.open();
      assert.deepEqual(beforeReset.score, review.current.score);
      assert.deepEqual(beforeReset.warning, review.current.warning);

      const restored = await flow.handle({ action: ["reset-levels"] });
      assert.deepEqual(restored.settings, DEFAULT_SCORE_SETTINGS);
      assert.deepEqual(restored.score, review.restored.score);
      assert.deepEqual(restored.warning, review.restored.warning);

      const reopened = await createScorePreferencesFlow({
        file,
        loadInput: SAME_DISPLAY_FULL_RESET_LOAD,
        ...options,
      }).open();
      assert.deepEqual(reopened.score, review.restored.score);
      assert.deepEqual(reopened.warning, review.restored.warning);
      assert.equal(file.writes.length, 2);
    },
  );
});

test("invalid edits fail validation without writing or changing saved collision settings", async () => {
  const options = { estimate: false, personPresent: false };
  const file = memoryFile();
  const store = openScoreSettings(file);
  const initialSave = await store.save(CUSTOM_COLLISION_SETTINGS);
  assert.equal(initialSave.ok, true);
  const savedContent = file.content;
  assert.equal(file.writes.length, 1);

  const invalidEdits = [
    {
      name: "equal adjacent thresholds",
      settings: {
        warning: 80.4,
        slowDown: 80.4,
        strongWarning: 80.5,
        multiplier: 10,
      },
      pattern: /Warning limit must be lower than slow down limit/,
    },
    {
      name: "descending thresholds",
      settings: {
        warning: 80.5,
        slowDown: 80.4,
        strongWarning: 80.3,
        multiplier: 10,
      },
      pattern: /lower than/,
    },
    {
      name: "two decimal places on threshold",
      settings: {
        warning: 80.35,
        slowDown: 80.4,
        strongWarning: 80.5,
        multiplier: 10,
      },
      pattern: /at most one decimal place/,
    },
    {
      name: "zero multiplier",
      settings: {
        warning: 80.3,
        slowDown: 80.4,
        strongWarning: 80.5,
        multiplier: 0,
      },
      pattern: /Multiplier must be a finite number above 0/,
    },
  ];

  const flow = createScorePreferencesFlow({
    file,
    loadInput: SPACE_HEAVY_LOAD.input,
    ...options,
  });
  const opened = await flow.open();
  assert.deepEqual(opened.settings, CUSTOM_COLLISION_SETTINGS);

  for (const invalid of invalidEdits) {
    const storeAttempt = await store.save(invalid.settings);
    assert.equal(storeAttempt.ok, false, invalid.name);
    assert.match(storeAttempt.problems.join(" "), invalid.pattern);

    const flowAttempt = await flow.handle({
      action: ["save-levels"],
      ...formValues(invalid.settings),
    });
    assert.ok(flowAttempt.problems.length > 0, invalid.name);
    assert.match(flowAttempt.problems.join(" "), invalid.pattern);
    assert.deepEqual(flowAttempt.settings, CUSTOM_COLLISION_SETTINGS);
    assert.deepEqual(
      flowAttempt.score,
      scoreWithSettings(SPACE_HEAVY_LOAD.input, CUSTOM_COLLISION_SETTINGS),
    );
    assert.deepEqual(
      flowAttempt.warning,
      describeScore(flowAttempt.score, options),
    );

    const collisionPreview = compareScoreSettingsRoundingCollision(
      COLLISION_PAIR,
      CUSTOM_COLLISION_SETTINGS,
      invalid.settings,
    );
    assert.equal(collisionPreview.valid, false, invalid.name);
    assert.match(collisionPreview.problems.join(" "), invalid.pattern);

    const revertPreview = scoreSettingsRevertReview(
      invalid.settings,
      SPACE_HEAVY_LOAD.input,
      options,
    );
    assert.equal(revertPreview.valid, false, invalid.name);
    assert.match(revertPreview.problems.join(" "), invalid.pattern);

    const invalidPreviewHtml = renderPage({
      title: "Invalid settings preview",
      body: [
        scoreSettingsRoundingCollisionSection(
          COLLISION_PAIR,
          CUSTOM_COLLISION_SETTINGS,
          invalid.settings,
        ),
        scoreSettingsRevertReviewSection(
          invalid.settings,
          SPACE_HEAVY_LOAD.input,
          options,
        ),
      ],
      announcement: null,
    });
    assert.match(invalidPreviewHtml, /role="alert"/);
    assert.match(invalidPreviewHtml, invalid.pattern);
    assert.doesNotMatch(invalidPreviewHtml, /<table|<form|<button/);

    assert.equal(file.writes.length, 1);
    assert.equal(file.content, savedContent);
  }

  // Reopen the simulated store and verify the collision settings remain intact.
  const reopened = await openScoreSettings(file).read();
  assert.deepEqual(reopened, {
    settings: CUSTOM_COLLISION_SETTINGS,
    problem: null,
  });
  const reopenedCollision = compareScoreSettingsRoundingCollision(
    COLLISION_PAIR,
    reopened.settings,
    DEFAULT_SCORE_SETTINGS,
  );
  assert.equal(reopenedCollision.valid, true);
  assert.equal(reopenedCollision.savedShareDisplay, true);
  assert.equal(reopenedCollision.multiplierSeparatesDisplay, true);
  assert.equal(file.writes.length, 1);
});

test("already-default second restore reports no changes and remains consistent after reopening", async (t) => {
  for (const viewer of [
    { name: "person present", personPresent: true },
    { name: "person absent", personPresent: false },
  ]) {
    await t.test(viewer.name, async () => {
      const options = {
        estimate: false,
        personPresent: viewer.personPresent,
      };
      const file = memoryFile();
      const flow = createScorePreferencesFlow({
        file,
        loadInput: SPACE_HEAVY_LOAD.input,
        ...options,
      });

      await flow.handle({
        action: ["save-levels"],
        ...formValues(CUSTOM_COLLISION_SETTINGS),
      });
      const firstRestore = await flow.handle({ action: ["reset-levels"] });
      assert.deepEqual(firstRestore.problems, []);
      assert.deepEqual(firstRestore.settings, DEFAULT_SCORE_SETTINGS);
      assert.equal(file.writes.length, 2);
      const firstRestoredContent = file.content;
      assert.equal(
        firstRestoredContent,
        `${JSON.stringify(DEFAULT_SCORE_SETTINGS, null, 2)}\n`,
      );

      for (const load of COLLISION_PAIR) {
        const alreadyDefaultReview = scoreSettingsRevertReview(
          firstRestore.settings,
          load.input,
          options,
        );
        assertReviewMatchesActual(
          alreadyDefaultReview,
          load.input,
          DEFAULT_SCORE_SETTINGS,
          options,
        );
        assert.equal(alreadyDefaultReview.alreadyDefault, true);
        assert.deepEqual(alreadyDefaultReview.changedFields, []);
        assert.equal(
          alreadyDefaultReview.settings.every((entry) => !entry.changed),
          true,
        );
        assert.equal(alreadyDefaultReview.scoreChanged, false);
        assert.equal(alreadyDefaultReview.confirmationChanged, false);
        assert.deepEqual(
          alreadyDefaultReview.current,
          alreadyDefaultReview.restored,
        );

        const html = renderPage({
          title: "Already-default revert review",
          body: [
            scoreSettingsRevertReviewSection(
              firstRestore.settings,
              load.input,
              options,
            ),
          ],
          announcement: null,
        });
        assert.match(html, /Settings already match the defaults\./);
        assert.match(html, /The confirmation requirement stays the same\./);
        assert.match(
          html,
          /The displayed score and warning level stay the same\./,
        );
        assert.doesNotMatch(html, /<form|<button|type="submit"/);
      }

      const defaultCollision = compareScoreSettingsRoundingCollision(
        COLLISION_PAIR,
        firstRestore.settings,
        DEFAULT_SCORE_SETTINGS,
      );
      assert.equal(defaultCollision.valid, true);
      assert.equal(defaultCollision.savedShareDisplay, false);
      assert.equal(defaultCollision.proposedShareDisplay, false);
      assert.equal(defaultCollision.multiplierChanged, false);
      assert.equal(defaultCollision.multiplierSeparatesDisplay, false);

      // Perform a second restore when already at defaults.
      const secondRestore = await flow.handle({ action: ["reset-levels"] });
      assert.deepEqual(secondRestore.problems, []);
      assert.deepEqual(secondRestore.settings, DEFAULT_SCORE_SETTINGS);
      assert.deepEqual(secondRestore.score, firstRestore.score);
      assert.deepEqual(secondRestore.warning, firstRestore.warning);
      assert.equal(file.content, firstRestoredContent);
      assert.equal(file.writes.length, 3);

      // Reopen the simulated store and verify scores and warnings stay identical.
      const reopenedStore = await openScoreSettings(file).read();
      assert.deepEqual(reopenedStore, {
        settings: DEFAULT_SCORE_SETTINGS,
        problem: null,
      });

      for (const load of COLLISION_PAIR) {
        const reopenedState = await createScorePreferencesFlow({
          file,
          loadInput: load.input,
          ...options,
        }).open();
        const expectedScore = scoreWithSettings(
          load.input,
          DEFAULT_SCORE_SETTINGS,
        );
        const expectedWarning = describeScore(expectedScore, options);

        assert.deepEqual(reopenedState.problems, []);
        assert.deepEqual(reopenedState.settings, DEFAULT_SCORE_SETTINGS);
        assert.deepEqual(reopenedState.score, expectedScore);
        assert.deepEqual(reopenedState.warning, expectedWarning);
      }
      assert.equal(file.writes.length, 3);
    });
  }
});
