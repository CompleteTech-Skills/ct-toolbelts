import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import { createScorePreferencesFlow } from "../packages/picker/src/score-preferences-flow.ts";
import {
  scoreSettingsRevertReview,
  scoreSettingsRevertReviewSection,
} from "../packages/picker/src/score-settings-revert-review.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const values = (settings) =>
  Object.fromEntries(
    Object.entries(settings).map(([key, value]) => [key, [String(value)]]),
  );

const loadInput = {
  items: Array.from({ length: 20 }, () => ({
    kind: "tool",
    tokens: 900,
    loaded: true,
  })),
  totalContext: 200_000,
};

function memoryFile(initial) {
  let content = initial;
  const writes = [];
  return {
    get content() {
      return content;
    },
    writes,
    async read() {
      return content;
    },
    async replace(text) {
      writes.push(text);
      content = text;
    },
  };
}

test("reviews each value, current and default warnings, and unattended confirmation", () => {
  const saved = {
    warning: 25.5,
    slowDown: 40,
    strongWarning: 50,
    multiplier: 10,
  };
  const review = scoreSettingsRevertReview(saved, loadInput, {
    estimate: false,
    personPresent: false,
  });

  assert.equal(review.valid, true);
  assert.deepEqual(review.changedFields, [
    "warning",
    "slowDown",
    "strongWarning",
    "multiplier",
  ]);
  assert.deepEqual(
    review.settings.map(({ key, saved: current, restored }) => [
      key,
      current,
      restored,
    ]),
    [
      ["warning", 25.5, 25],
      ["slowDown", 40, 50],
      ["strongWarning", 50, 75],
      ["multiplier", 10, 5],
    ],
  );
  assert.deepEqual(
    [review.current.score.display, review.restored.score.display],
    ["55", "32.5"],
  );
  assert.deepEqual(
    [review.current.warning.level, review.restored.warning.level],
    ["strong-warning", "warning"],
  );
  assert.deepEqual(
    [review.current.warning.confirm, review.restored.warning.confirm],
    ["waiting", "none"],
  );
  assert.equal(review.confirmationChanged, true);
  assert.equal(review.alreadyDefault, false);
  assert.equal(review.scoreChanged, true);
});

test("keeps changed values distinct from an already-default configuration when score matches", () => {
  const review = scoreSettingsRevertReview(
    { ...DEFAULT_SCORE_SETTINGS, warning: 25.5 },
    { items: [], totalContext: 200_000 },
    { estimate: false, personPresent: true },
  );
  assert.equal(review.valid, true);
  assert.equal(review.alreadyDefault, false);
  assert.deepEqual(review.changedFields, ["warning"]);
  assert.equal(review.scoreChanged, false);
  assert.deepEqual(
    [review.current.score.display, review.restored.score.display],
    ["0", "0"],
  );

  const defaults = scoreSettingsRevertReview(
    DEFAULT_SCORE_SETTINGS,
    { items: [], totalContext: 200_000 },
    { estimate: false, personPresent: true },
  );
  assert.equal(defaults.valid, true);
  assert.equal(defaults.alreadyDefault, true);
  assert.deepEqual(defaults.changedFields, []);
});

test("reviews an unknown capacity without inventing a score or confirmation change", () => {
  const review = scoreSettingsRevertReview(
    { ...DEFAULT_SCORE_SETTINGS, multiplier: 9 },
    { items: [{ kind: "tool", tokens: 100, loaded: true }] },
    { estimate: true, personPresent: false },
  );
  assert.equal(review.valid, true);
  assert.equal(review.current.score.level, null);
  assert.equal(review.restored.score.level, null);
  assert.equal(review.current.warning.label, "Unknown");
  assert.equal(review.current.warning.confirm, "none");
  assert.equal(review.confirmationChanged, false);
  assert.equal(review.scoreChanged, false);
});

test("preview is read-only and matches the actual reset through preferences flow", async () => {
  const saved = {
    warning: 20,
    slowDown: 40,
    strongWarning: 60,
    multiplier: 10,
  };
  const file = memoryFile(JSON.stringify(saved));
  const review = scoreSettingsRevertReview(saved, loadInput, {
    estimate: false,
    personPresent: false,
  });
  assert.equal(review.valid, true);
  assert.equal(file.writes.length, 0);
  assert.equal(file.content, JSON.stringify(saved));

  const flow = createScorePreferencesFlow({
    file,
    loadInput,
    estimate: false,
    personPresent: false,
  });
  const current = await flow.open();
  assert.deepEqual(current.score, review.current.score);
  assert.deepEqual(current.warning, review.current.warning);
  const restored = await flow.handle({ action: ["reset-levels"] });
  assert.deepEqual(restored.settings, DEFAULT_SCORE_SETTINGS);
  assert.deepEqual(restored.score, review.restored.score);
  assert.deepEqual(restored.warning, review.restored.warning);
  assert.deepEqual(JSON.parse(file.content), DEFAULT_SCORE_SETTINGS);
  assert.equal(file.writes.length, 1);
});

test("renders a standalone read-only reset review", () => {
  const html = renderPage({
    title: "Reset review",
    body: [
      scoreSettingsRevertReviewSection(
        { ...DEFAULT_SCORE_SETTINGS, multiplier: 10 },
        loadInput,
        { estimate: false, personPresent: false },
      ),
    ],
    announcement: null,
  });
  assert.match(html, /Review restoring default score settings/);
  assert.match(html, /Multiplier/);
  assert.match(html, /No confirmation/);
  assert.match(html, /The confirmation requirement stays the same\./);
  assert.doesNotMatch(html, /<form|<button|type="submit"/);
});
