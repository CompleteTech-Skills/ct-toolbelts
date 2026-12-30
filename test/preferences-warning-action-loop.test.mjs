import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import {
  createPreferencesWarningActionLoop,
  RETURN_TO_WARNING_REVIEW_ACTION,
} from "../packages/picker/src/preferences-warning-action-loop.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  CONFIRM_LOAD_WARNING_ACTION,
  createWarningConfirmationReview,
} from "../packages/picker/src/warning-confirmation-review.ts";

function memoryFile() {
  let content;
  let failReplace = false;
  return {
    get content() {
      return content;
    },
    set failReplace(value) {
      failReplace = value;
    },
    async read() {
      return content;
    },
    async replace(text) {
      if (failReplace) throw new Error("in-memory write failed");
      content = text;
    },
  };
}

const preferences = (file) => ({
  file,
  loadInput: {
    items: Array.from({ length: 20 }, () => ({
      kind: "tool",
      tokens: 900,
      loaded: true,
    })),
    totalContext: 200_000,
  },
  estimate: false,
  personPresent: true,
});

const proposal = {
  proposalId: "proposed-set-1",
  items: [
    { id: "tool-a", kind: "tool", name: "Alpha", version: "1.0" },
    { id: "skill-b", kind: "skill", name: "Beta", version: "2.0" },
  ],
};

const save = (warning, slowDown, strongWarning, multiplier) => ({
  action: ["save-levels"],
  warning: [String(warning)],
  slowDown: [String(slowDown)],
  strongWarning: [String(strongWarning)],
  multiplier: [String(multiplier)],
});

test("saved settings review the same proposal with the flow's score and warning, without confirming it", async () => {
  const file = memoryFile();
  const loop = createPreferencesWarningActionLoop({
    preferences: preferences(file),
    proposal,
  });

  const editor = await loop.open();
  assert.equal(editor.stage, "preferences");
  assert.match(renderPage(editor.view), /Load score settings/);
  assert.match(renderPage(editor.view), /Return to load score review/);

  const returned = await loop.handle({
    action: [RETURN_TO_WARNING_REVIEW_ACTION],
  });
  assert.equal(returned.stage, "warning-review");
  assert.equal(returned.snapshot.proposalId, proposal.proposalId);

  const changedLevel = await loop.handle(save(35, 50, 75, 5));
  assert.equal(changedLevel.stage, "warning-review");
  assert.equal(changedLevel.snapshot.proposalId, proposal.proposalId);
  assert.deepEqual(changedLevel.snapshot.items, proposal.items);
  assert.equal(changedLevel.snapshot.warning.score, "32.5");
  assert.equal(changedLevel.snapshot.warning.level, "good");
  assert.deepEqual(
    changedLevel.snapshot.warning,
    changedLevel.preferences.warning,
  );
  assert.equal(changedLevel.snapshot.warning.confirm, "none");
  assert.deepEqual(
    changedLevel.snapshot,
    createWarningConfirmationReview({
      proposal,
      score: changedLevel.preferences.score,
      options: { estimate: false, personPresent: true },
    }),
  );

  const changedMultiplier = await loop.handle(save(25, 50, 75, 10));
  assert.equal(changedMultiplier.stage, "warning-review");
  assert.equal(changedMultiplier.snapshot.proposalId, proposal.proposalId);
  assert.equal(changedMultiplier.snapshot.warning.score, "55");
  assert.equal(changedMultiplier.snapshot.warning.level, "slow-down");
  assert.equal(changedMultiplier.preferences.score.display, "55");
});

test("invalid limits and failed storage stay in preferences with effective settings intact", async () => {
  const file = memoryFile();
  const loop = createPreferencesWarningActionLoop({
    preferences: preferences(file),
    proposal,
  });
  const initial = await loop.open();
  const invalid = await loop.handle(save(50, 40, 75, 5));
  assert.equal(invalid.stage, "preferences");
  assert.deepEqual(invalid.preferences.settings, DEFAULT_SCORE_SETTINGS);
  assert.equal(
    invalid.preferences.score.display,
    initial.preferences.score.display,
  );
  assert.match(invalid.preferences.problems[0], /lower than slow down limit/i);
  assert.match(renderPage(invalid.view), /Load score settings/);
  assert.equal(file.content, undefined);

  file.failReplace = true;
  const failed = await loop.handle(save(20, 40, 60, 5));
  assert.equal(failed.stage, "preferences");
  assert.deepEqual(failed.preferences.settings, DEFAULT_SCORE_SETTINGS);
  assert.match(failed.preferences.problems[0], /could not save/i);

  const failedReset = await loop.handle({ action: ["reset-levels"] });
  assert.equal(failedReset.stage, "preferences");
  assert.deepEqual(failedReset.preferences.settings, DEFAULT_SCORE_SETTINGS);
  assert.match(failedReset.preferences.problems[0], /could not restore/i);
});

test("successful reset returns to the review and a required confirmation is only displayed", async () => {
  const file = memoryFile();
  const loop = createPreferencesWarningActionLoop({
    preferences: { ...preferences(file), personPresent: false },
    proposal,
  });
  await loop.open();

  const strong = await loop.handle(save(10, 20, 30, 5));
  assert.equal(strong.stage, "warning-review");
  assert.equal(strong.snapshot.warning.level, "strong-warning");
  assert.equal(strong.snapshot.warning.confirm, "waiting");
  assert.equal(
    strong.snapshot.view.body.some(
      (node) => typeof node !== "string" && node.tag === "form",
    ),
    false,
  );

  const restored = await loop.handle({ action: ["reset-levels"] });
  assert.equal(restored.stage, "warning-review");
  assert.deepEqual(restored.preferences.settings, DEFAULT_SCORE_SETTINGS);
  assert.equal(restored.snapshot.proposalId, proposal.proposalId);
  assert.equal(restored.snapshot.warning.level, "warning");
  assert.equal(
    JSON.parse(file.content).multiplier,
    DEFAULT_SCORE_SETTINGS.multiplier,
  );

  const clickLoop = createPreferencesWarningActionLoop({
    preferences: preferences(file),
    proposal,
  });
  await clickLoop.open();
  const needsClick = await clickLoop.handle(save(10, 20, 30, 5));
  assert.equal(needsClick.snapshot.warning.confirm, "click");
  assert.match(renderPage(needsClick.view), /Confirm proposed load/);
  assert.equal(
    needsClick.view.body
      .flatMap((node) => (node.tag === "form" ? [node] : []))
      .some((form) =>
        form.children.some(
          (child) =>
            typeof child !== "string" &&
            child.tag === "input" &&
            child.attrs.name === "action" &&
            child.attrs.value === CONFIRM_LOAD_WARNING_ACTION,
        ),
      ),
    true,
  );
  assert.equal(RETURN_TO_WARNING_REVIEW_ACTION, "return-to-warning-review");
});
