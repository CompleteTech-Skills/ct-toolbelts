import assert from "node:assert/strict";
import test from "node:test";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import { pickerLiveRegionBusyAncestry } from "../packages/picker/src/picker-live-region-busy-ancestry.ts";
import { searchView } from "../packages/picker/src/search-view.ts";
import { createSaveQuestionDoubleSubmitController } from "../packages/picker/src/save-question-double-submit.ts";
import { SAVE_QUESTION_ACTION } from "../packages/picker/src/save-belt-screen.ts";
import { el } from "../packages/picker/src/picker-view.ts";

const emptyResults = {
  state: "results",
  text: "lint",
  rows: [],
  skipped: [],
};

test("compares loading, partial, settled, and error announcement fixtures", () => {
  const fixtures = [
    {
      name: "loading",
      view: searchView({ state: "loading", text: "lint" }),
      busy: true,
      role: "status",
    },
    {
      name: "partial",
      view: searchView({
        ...emptyResults,
        skipped: [{ source: "remote", reason: "offline" }],
        pendingSources: ["local"],
      }),
      busy: true,
      role: "status",
    },
    {
      name: "settled",
      view: searchView(emptyResults),
      busy: false,
      role: "status",
    },
    {
      name: "error",
      view: searchView({
        state: "error",
        text: "lint",
        message: "Unavailable.",
      }),
      busy: true,
      role: "alert",
    },
  ];

  for (const fixture of fixtures) {
    const tree = el(
      "section",
      { id: fixture.name, "aria-busy": fixture.busy ? "true" : "false" },
      ...fixture.view.body,
      el(
        "p",
        { id: `${fixture.name}-announcement`, role: fixture.role },
        fixture.view.announcement ?? "Results settled.",
      ),
    );
    const problems = pickerLiveRegionBusyAncestry([tree]);
    assert.equal(problems.length, fixture.busy ? 1 : 0, fixture.name);
    if (fixture.busy) {
      assert.equal(
        problems[0].region,
        `p#${fixture.name}-announcement [role="${fixture.role}"]`,
      );
      assert.equal(
        problems[0].busyAncestor,
        `section#${fixture.name} [aria-busy="true"]`,
      );
    }
  }
});

test("finds a live region under a busy ancestor and names both nodes", () => {
  const problems = pickerLiveRegionBusyAncestry([
    el(
      "section",
      { id: "results-region", "aria-busy": " TRUE " },
      el("p", { id: "results-status", role: "status" }, "Results updated."),
    ),
  ]);

  assert.deepEqual(problems, [
    {
      region: 'p#results-status [role="status"]',
      busyAncestor: 'section#results-region [aria-busy="true"]',
    },
  ]);
});

test("reports each active busy ancestor, including a live region's own flag", () => {
  const problems = pickerLiveRegionBusyAncestry([
    el(
      "main",
      { id: "picker", "aria-busy": "true" },
      el(
        "section",
        { id: "warning-panel", "aria-busy": "true" },
        el(
          "div",
          { id: "warning", role: "alert", "aria-busy": "true" },
          "Failed.",
        ),
      ),
    ),
  ]);

  assert.deepEqual(problems, [
    {
      region: 'div#warning [role="alert"]',
      busyAncestor: 'main#picker [aria-busy="true"]',
    },
    {
      region: 'div#warning [role="alert"]',
      busyAncestor: 'section#warning-panel [aria-busy="true"]',
    },
    {
      region: 'div#warning [role="alert"]',
      busyAncestor: 'div#warning [aria-busy="true"]',
    },
  ]);
});

test("ignores bare boolean aria-busy attributes", () => {
  const problems = pickerLiveRegionBusyAncestry([
    el(
      "section",
      { id: "picker", "aria-busy": true },
      el("p", { id: "status", role: "status" }, "Working."),
    ),
  ]);

  assert.deepEqual(problems, []);
});

test("ignores siblings and cleared busy flags", () => {
  const problems = pickerLiveRegionBusyAncestry([
    el(
      "section",
      { id: "settled", "aria-busy": "false" },
      el("p", { id: "settled-status", role: "status" }, "Loaded."),
    ),
    el(
      "section",
      { id: "other", "aria-busy": "true" },
      el("p", {}, "Working."),
    ),
    el("p", { id: "outside-alert", role: "alert" }, "Saved elsewhere."),
  ]);

  assert.deepEqual(problems, []);
});

test("checks the real save-question pending form and leaves its announcement separate", async () => {
  const question = buildSaveQuestion({
    candidates: [
      {
        ref: { kind: "skill", id: "skill-1" },
        item: {
          kind: "skill",
          name: "site-check",
          repo: "github.com/example/skills",
          path: "skills/site-check",
          commit: "a".repeat(40),
        },
      },
    ],
    events: [{ type: "use", item: { kind: "skill", id: "skill-1" }, round: 1 }],
    job: "Site Check",
    takenNames: [],
  });
  let finish;
  const controller = createSaveQuestionDoubleSubmitController(
    question,
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const pending = controller.submit({
    action: [SAVE_QUESTION_ACTION],
    choice: ["save"],
    name: [question.suggestedName],
    selected: ["0"],
  });

  assert.equal(pending.accepted, true);
  assert.match(pending.view.announcement, /Saving this belt/);
  assert.deepEqual(pickerLiveRegionBusyAncestry(pending.view.body), [
    {
      region: 'p [role="status"]',
      busyAncestor: 'form [aria-busy="true"]',
    },
  ]);
  finish({ status: "stored", entry: {} });
  await pending.completion;
});
