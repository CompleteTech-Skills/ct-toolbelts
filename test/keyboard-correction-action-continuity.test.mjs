import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import { contextSizeView } from "../packages/picker/src/context-size-view.ts";
import { auditPickerFormErrors } from "../packages/picker/src/picker-form-error-associations.ts";
import { findKeyboardActionAmbiguities } from "../packages/picker/src/picker-keyboard-action-equivalence.ts";
import { saveQuestionView } from "../packages/picker/src/save-belt-screen.ts";
import { scoreSettingsView } from "../packages/picker/src/score-settings-view.ts";
import { el, renderPage } from "../packages/picker/src/picker-view.ts";

const key = { agent: "demo-agent", model: "demo-model" };
const time = "2026-12-30T10:00:00.000Z";
const skill = (path, commit) => ({
  kind: "skill",
  name: "sample-skill",
  repo: "github.com/example/skills",
  path,
  commit: commit.repeat(40),
});

function saveQuestion() {
  return buildSaveQuestion({
    candidates: [
      {
        ref: { kind: "skill", id: "skill:one" },
        item: skill("skills/one", "a"),
      },
      {
        ref: { kind: "skill", id: "skill:two" },
        item: skill("skills/two", "b"),
      },
    ],
    events: [
      {
        type: "load",
        item: { kind: "skill", id: "skill:one" },
        cause: "user",
        time,
        round: 1,
      },
      {
        type: "load",
        item: { kind: "skill", id: "skill:two" },
        cause: "automatic",
        time,
        round: 1,
      },
    ],
    job: "Example task",
    takenNames: [],
  });
}

function audit(view) {
  assert.deepEqual(auditPickerFormErrors(view).problems, []);
  assert.deepEqual(findKeyboardActionAmbiguities(view), []);
}

test("real picker correction views keep errors associated and actions reachable", () => {
  const scoreBefore = scoreSettingsView(DEFAULT_SCORE_SETTINGS);
  audit(scoreBefore);
  const scoreRejected = scoreSettingsView(
    DEFAULT_SCORE_SETTINGS,
    [
      "Warning limit must be lower than slow down limit.",
      "Multiplier must be a plain decimal number.",
    ],
    {
      warning: ["75"],
      slowDown: ["20"],
      strongWarning: ["90"],
      multiplier: ["bad"],
    },
  );
  audit(scoreRejected);
  const scoreMarkup = renderPage(scoreRejected);
  assert.match(
    scoreMarkup,
    /aria-invalid="true" aria-describedby="score-setting-warning-error"/,
  );
  assert.match(scoreMarkup, /aria-describedby="score-setting-slowDown-error"/);
  assert.match(
    scoreMarkup,
    /aria-describedby="score-setting-multiplier-error"/,
  );
  assert.match(
    scoreMarkup,
    /Warning limit must be lower than slow down limit\./,
  );
  assert.match(scoreMarkup, /Multiplier must be a plain decimal number\./);
  assert.match(scoreMarkup, /<button type="submit">Save<\/button>/);
  assert.match(scoreMarkup, /Restore defaults/);
  assert.match(scoreRejected.announcement, /Warning limit must be lower/);
  const scoreCorrected = scoreSettingsView(DEFAULT_SCORE_SETTINGS, []);
  audit(scoreCorrected);
  assert.doesNotMatch(
    renderPage(scoreCorrected),
    /score-setting-(?:warning|slowDown|strongWarning|multiplier)-error|aria-invalid|Warning limit must be lower|Multiplier must be a plain decimal number/,
  );

  const contextBefore = contextSizeView(key, { state: "unasked" });
  audit(contextBefore);
  const contextRejected = contextSizeView(
    key,
    { state: "unasked" },
    "Enter a whole number using digits only.",
    { value: "999999", status: "unsaved" },
  );
  audit(contextRejected);
  const contextMarkup = renderPage(contextRejected);
  assert.match(
    contextMarkup,
    /id="context-size"[^>]*aria-invalid="true"[^>]*aria-describedby="context-size-error"/,
  );
  assert.match(contextMarkup, /id="context-size-error"[^>]*role="alert"/);
  assert.match(contextMarkup, /Enter a whole number using digits only\./);
  assert.match(contextMarkup, /Save/);
  assert.match(contextMarkup, /Not sure/);
  assert.equal(
    contextRejected.announcement,
    "Enter a whole number using digits only.",
  );
  const contextCorrected = contextSizeView(key, {
    state: "set",
    tokens: 128_000,
  });
  audit(contextCorrected);
  assert.doesNotMatch(
    renderPage(contextCorrected),
    /context-size-error|aria-invalid|digits only/,
  );

  const question = saveQuestion();
  const saveBefore = saveQuestionView(question);
  audit(saveBefore);
  const saveRejected = saveQuestionView(question, {
    name: "",
    message: "Enter a belt name before saving.",
  });
  const saveErrorAudit = auditPickerFormErrors(saveRejected, {
    inferInvalidFieldsFromView: false,
    invalidFieldNames: ["name"],
  });
  assert.equal(saveErrorAudit.invalidFieldsInspected, 1);
  assert.deepEqual(
    saveErrorAudit.problems.map(({ kind, field }) => [kind, field.name]),
    [["missing-error-association", "name"]],
  );
  assert.deepEqual(findKeyboardActionAmbiguities(saveRejected), []);
  const saveMarkup = renderPage(saveRejected);
  assert.match(
    saveMarkup,
    /role="status"[^>]*>Enter a belt name before saving\./,
  );
  assert.match(saveMarkup, /name="name" value=""/);
  assert.match(saveMarkup, /name="selected"/);
  assert.match(saveMarkup, />Save<\/button>/);
  assert.match(saveMarkup, />Not now<\/button>/);
  assert.match(saveMarkup, /Don’t ask in this project/);
  assert.equal(saveRejected.announcement, "Enter a belt name before saving.");
  const saveCorrected = saveQuestionView(question, { name: "example-task" });
  audit(saveCorrected);
  assert.doesNotMatch(
    renderPage(saveCorrected),
    /Enter a belt name before saving/,
  );
});

test("each audit catches its intended synthetic correction regression", () => {
  const brokenAssociation = {
    title: "Broken form",
    announcement: "Correct the field.",
    body: [
      el(
        "form",
        {},
        el("label", { for: "broken-field" }, "A required value"),
        el("input", {
          id: "broken-field",
          name: "value",
          "aria-invalid": "true",
        }),
        el("p", { class: "error" }, "Enter a valid value."),
        el("button", { type: "submit" }, "Save"),
      ),
    ],
  };
  const errorReport = auditPickerFormErrors(brokenAssociation);
  assert.equal(errorReport.problems.length, 1);
  assert.equal(errorReport.problems[0].kind, "missing-error-association");

  const brokenActions = {
    title: "Broken actions",
    announcement: null,
    body: [
      el(
        "form",
        {},
        el("input", { type: "hidden", name: "choice", value: "save" }),
        el("button", { type: "submit" }, "Continue"),
      ),
      el(
        "form",
        {},
        el("input", { type: "hidden", name: "choice", value: "cancel" }),
        el("button", { type: "submit" }, "Continue"),
      ),
    ],
  };
  assert.deepEqual(auditPickerFormErrors(brokenActions).problems, []);
  const ambiguities = findKeyboardActionAmbiguities(brokenActions);
  assert.equal(ambiguities.length, 1);
  assert.equal(ambiguities[0].firstLabel, "Continue");
  assert.equal(ambiguities[0].secondLabel, "Continue");
});
