import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { el } from "../packages/picker/src/picker-view.ts";
import { searchView } from "../packages/picker/src/search-view.ts";
import { scoreSettingsView } from "../packages/picker/src/score-settings-view.ts";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";

const view = (...body) => ({ title: "Picker", body, announcement: null });

test("explicit labels require an existing labelable native control", () => {
  const problems = accessibilityProblems(
    view(
      el("label", { for: "heading" }, "Heading label"),
      el("h2", { id: "heading" }, "Section"),
      el("label", { for: "hidden" }, "Hidden label"),
      el("input", { id: "hidden", type: "hidden" }),
      el("label", { for: "choice" }, "Choice"),
      el("select", { id: "choice" }),
      el("label", {}, "Ordinary checkbox", el("input", { type: "checkbox" })),
    ),
  );

  assert.deepEqual(
    problems.map(({ rule, message }) => [rule, message]),
    [
      [
        "label",
        'label for must target a labelable control; id "heading" targets h2.',
      ],
      [
        "label",
        'label for must target a labelable control; id "hidden" targets input[type="hidden"].',
      ],
    ],
  );
});

test("explicit and wrapped labels do not label a different nested control", () => {
  const problems = accessibilityProblems(
    view(
      el(
        "label",
        { for: "first" },
        "First",
        el("input", { id: "first", type: "checkbox" }),
        el("input", { id: "second", type: "checkbox" }),
      ),
      el(
        "label",
        { for: "third" },
        "Third",
        el("input", { id: "third", type: "checkbox" }),
      ),
      el("label", { for: "missing" }, "Missing"),
    ),
  );

  assert.deepEqual(
    problems.map(({ rule }) => rule),
    ["label", "reference"],
  );
  assert.match(problems[0].message, /input needs a visible label/);
  assert.match(problems[1].message, /refers to missing id "missing"/);
});

test("representative search and settings views have no label diagnostics", () => {
  const search = searchView({
    state: "results",
    text: "lint",
    rows: [
      {
        id: "skill-1",
        kind: "skill",
        name: "Lint helper",
        description: "Checks formatting rules.",
        provider: "Example Org",
        sources: ["skills.sh"],
        trust: "verified",
        scores: [],
      },
    ],
    skipped: [],
  });
  const settings = scoreSettingsView(DEFAULT_SCORE_SETTINGS);

  assert.deepEqual(
    accessibilityProblems(search).filter(({ rule }) => rule === "label"),
    [],
  );
  assert.deepEqual(
    accessibilityProblems(settings).filter(({ rule }) => rule === "label"),
    [],
  );
});
