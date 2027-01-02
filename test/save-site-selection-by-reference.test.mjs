import assert from "node:assert/strict";
import test from "node:test";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import {
  SAVE_QUESTION_ACTION,
  saveQuestionView,
  submitSaveQuestion,
} from "../packages/picker/src/save-belt-screen.ts";
import {
  describeSaveQuestionSiteAttribution,
  saveQuestionSiteAttributionView,
} from "../packages/picker/src/save-question-site-attribution.ts";

const TIME = "2026-12-30T10:00:00.000Z";

function textOf(node) {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("");
}

function isHidden(node) {
  return typeof node !== "string" && Object.hasOwn(node.attrs, "hidden");
}

function findElements(node, predicate, out = []) {
  if (typeof node === "string") return out;
  if (predicate(node)) out.push(node);
  for (const child of node.children) findElements(child, predicate, out);
  return out;
}

function extractVisibleAttribution(view) {
  const groups = findElements(
    view,
    (node) =>
      node.tag === "section" &&
      Object.hasOwn(node.attrs, "data-save-attribution-group"),
  );
  const sites = [];
  let unspecifiedSkills = [];
  let selectedTools = [];

  for (const group of groups) {
    if (isHidden(group)) continue;
    const heading = findElements(group, (node) => node.tag === "h4")[0];
    assert.ok(heading, "visible attribution group should have an h4 heading");
    const headingText = textOf(heading);
    const visibleItems = findElements(
      group,
      (node) =>
        node.tag === "li" &&
        Object.hasOwn(node.attrs, "data-save-attribution-item") &&
        !isHidden(node),
    );
    assert.ok(
      visibleItems.length > 0,
      `visible group "${headingText}" should contain at least one visible item`,
    );

    if (headingText === "Selected skills without found_on") {
      unspecifiedSkills = visibleItems.map((li) => ({
        index: Number(li.attrs["data-save-attribution-item"]),
        text: textOf(li),
      }));
    } else if (headingText === "Selected tools (no skill discovery sites)") {
      selectedTools = visibleItems.map((li) => ({
        index: Number(li.attrs["data-save-attribution-item"]),
        text: textOf(li),
      }));
    } else {
      sites.push({
        site: headingText,
        folders: visibleItems.map((li) => ({
          index: Number(li.attrs["data-save-attribution-item"]),
          text: textOf(li),
        })),
      });
    }
  }

  return { sites, unspecifiedSkills, selectedTools };
}

function expectedVisibleAttribution(question, selected) {
  const attribution = describeSaveQuestionSiteAttribution(question, selected);
  return {
    sites: attribution.sites.map(({ site, folders }) => ({
      site,
      folders: folders.map((folder) => ({
        index: folder.index,
        text: `${folder.name} — ${folder.repo} / ${folder.path}`,
      })),
    })),
    unspecifiedSkills: attribution.unspecifiedSkills.map((folder) => ({
      index: folder.index,
      text: `${folder.name} — ${folder.repo} / ${folder.path}`,
    })),
    selectedTools: attribution.selectedTools.map((tool) => ({
      index: tool.index,
      text: tool.text,
    })),
  };
}

function makeCandidates() {
  return [
    {
      ref: { kind: "skill", id: "shared-id" },
      item: {
        kind: "skill",
        name: "common",
        repo: "github.com/example/skills",
        path: "skills/alpha",
        commit: "a".repeat(40),
        found_on: ["skills.sh", "skillsmp"],
      },
    },
    {
      ref: { kind: "skill", id: "namesake-beta" },
      item: {
        kind: "skill",
        name: "common",
        repo: "github.com/example/skills",
        path: "skills/beta",
        commit: "b".repeat(40),
        found_on: ["skills.sh"],
      },
    },
    {
      ref: { kind: "skill", id: "namesake-other-repo" },
      item: {
        kind: "skill",
        name: "common",
        repo: "github.com/another/skills",
        path: "skills/alpha",
        commit: "c".repeat(40),
        found_on: ["skillsmp", "clawhub"],
      },
    },
    {
      ref: { kind: "skill", id: "no-site" },
      item: {
        kind: "skill",
        name: "unlisted",
        repo: "github.com/example/skills",
        path: "skills/unlisted",
        commit: "d".repeat(40),
      },
    },
    {
      ref: { kind: "tool", id: "shared-id" },
      item: {
        kind: "tool",
        server: "common",
        package: "npm:@example/common@1.0.0",
        tools: [{ name: "lookup", fingerprint: `sha256:${"e".repeat(64)}` }],
      },
    },
  ];
}

function makeQuestion(
  candidates = makeCandidates(),
  usedRefs = [candidates[0].ref],
) {
  return buildSaveQuestion({
    candidates,
    events: usedRefs.map((item) => ({
      type: "use",
      item,
      time: TIME,
      round: 1,
    })),
    job: "site-selection",
    takenNames: [],
  });
}

function formAttributionSnapshot(pickerView) {
  const form = pickerView.body[0];
  assert.ok(form && typeof form !== "string" && form.tag === "form");
  const controls = JSON.parse(form.attrs["data-save-attribution"]);
  const checkboxes = findElements(
    form,
    (node) =>
      node.tag === "input" &&
      node.attrs.type === "checkbox" &&
      node.attrs.name === "selected",
  );
  const checkedPositions = checkboxes
    .filter((input) => Object.hasOwn(input.attrs, "checked"))
    .map((input) => Number(input.attrs.value));

  const expectedVisibleIndexes = new Set();
  const seenFolders = new Set();
  for (const position of checkedPositions) {
    const control = controls[position];
    assert.ok(control, `missing attribution control for checkbox ${position}`);
    if (control.folder !== undefined) {
      if (seenFolders.has(control.folder)) continue;
      seenFolders.add(control.folder);
    }
    for (const index of control.indexes) expectedVisibleIndexes.add(index);
  }

  const visibleItemIndexes = new Set(
    findElements(
      form,
      (node) =>
        node.tag === "li" &&
        Object.hasOwn(node.attrs, "data-save-attribution-item") &&
        !isHidden(node),
    ).map((li) => Number(li.attrs["data-save-attribution-item"])),
  );

  const visibleGroups = findElements(
    form,
    (node) =>
      node.tag === "section" &&
      Object.hasOwn(node.attrs, "data-save-attribution-group") &&
      !isHidden(node),
  );

  return {
    checkedPositions,
    expectedVisibleIndexes,
    visibleItemIndexes,
    visibleGroups,
  };
}

test("visible site sections and folder rows match describeSaveQuestionSiteAttribution across selections and order", () => {
  const candidates = makeCandidates();
  const question = makeQuestion(candidates, [
    candidates[0].ref,
    candidates[4].ref,
  ]);
  const allRefs = question.items.map((entry) => entry.ref);

  const scenarios = [
    { name: "default used selection", selected: undefined },
    { name: "explicit empty selection", selected: [] },
    { name: "all items selected", selected: allRefs },
    { name: "reversed selection", selected: [...allRefs].reverse() },
    {
      name: "repeated references",
      selected: [allRefs[1], allRefs[4], allRefs[1], allRefs[0], allRefs[4]],
    },
    {
      name: "skill only with colliding tool id",
      selected: [{ kind: "skill", id: "shared-id" }],
    },
    {
      name: "tool only with colliding skill id",
      selected: [{ kind: "tool", id: "shared-id" }],
    },
    {
      name: "unknown reference ignored",
      selected: [{ kind: "skill", id: "does-not-exist" }],
    },
    {
      name: "namesake folders at overlapping sites",
      selected: [allRefs[0], allRefs[1], allRefs[2]],
    },
    {
      name: "unspecified skill and tool with no site",
      selected: [allRefs[3], allRefs[4]],
    },
  ];

  for (const scenario of scenarios) {
    const view = saveQuestionSiteAttributionView(question, scenario.selected);
    assert.deepEqual(
      extractVisibleAttribution(view),
      expectedVisibleAttribution(question, scenario.selected),
      scenario.name,
    );
  }

  const reorderedCandidates = [...candidates].reverse();
  const reorderedQuestion = makeQuestion(reorderedCandidates, [
    reorderedCandidates[0].ref,
    reorderedCandidates[2].ref,
  ]);
  for (const selected of [
    undefined,
    [],
    reorderedQuestion.items.map((entry) => entry.ref),
    [reorderedQuestion.items[4].ref, reorderedQuestion.items[2].ref],
  ]) {
    const view = saveQuestionSiteAttributionView(reorderedQuestion, selected);
    assert.deepEqual(
      extractVisibleAttribution(view),
      expectedVisibleAttribution(reorderedQuestion, selected),
    );
  }
});

test("first-match behavior is preserved for repeated references in question items", () => {
  const candidates = [
    {
      ref: { kind: "skill", id: "dup-id" },
      item: {
        kind: "skill",
        name: "first-folder",
        repo: "github.com/example/skills",
        path: "skills/first",
        commit: "1".repeat(40),
        found_on: ["skills.sh"],
      },
    },
    {
      ref: { kind: "tool", id: "dup-id" },
      item: {
        kind: "tool",
        server: "tool-same-id",
        package: "npm:@example/tool@1.0.0",
        tools: [{ name: "ping", fingerprint: `sha256:${"2".repeat(64)}` }],
      },
    },
    {
      ref: { kind: "skill", id: "dup-id" },
      item: {
        kind: "skill",
        name: "second-folder",
        repo: "github.com/example/skills",
        path: "skills/second",
        commit: "3".repeat(40),
        found_on: ["skillsmp"],
      },
    },
  ];
  const question = makeQuestion(candidates, []);
  // Only the second duplicate row is checked; view preserves findIndex first-match (index 0).
  question.items[2].checked = true;

  const view = saveQuestionSiteAttributionView(question);
  const visible = extractVisibleAttribution(view);
  assert.deepEqual(visible, {
    sites: [
      {
        site: "skills.sh",
        folders: [
          {
            index: 0,
            text: "first-folder — github.com/example/skills / skills/first",
          },
        ],
      },
    ],
    unspecifiedSkills: [],
    selectedTools: [],
  });

  // Explicit selection of the colliding tool id still selects only index 1.
  const toolView = saveQuestionSiteAttributionView(question, [
    { kind: "tool", id: "dup-id" },
  ]);
  assert.deepEqual(extractVisibleAttribution(toolView), {
    sites: [],
    unspecifiedSkills: [],
    selectedTools: [{ index: 1, text: "tool-same-id (ping)" }],
  });
});

test("saveQuestionSiteAttributionView looks up selected references without rescanning question items", () => {
  const candidates = [];
  for (let i = 0; i < 40; i++) {
    candidates.push({
      ref: { kind: "skill", id: `skill-${i}` },
      item: {
        kind: "skill",
        name: `skill-${i}`,
        repo: "github.com/example/skills",
        path: `skills/s-${i}`,
        commit: i.toString(16).padStart(40, "0"),
        found_on: [i % 2 === 0 ? "skills.sh" : "skillsmp"],
      },
    });
  }
  const question = makeQuestion(candidates, []);
  let itemReads = 0;
  const trackedItems = new Proxy(question.items, {
    get(target, prop, receiver) {
      if (typeof prop === "string" && /^\d+$/.test(prop)) itemReads++;
      return Reflect.get(target, prop, receiver);
    },
  });
  const trackedQuestion = { ...question, items: trackedItems };
  const selected = [...question.items.map((entry) => entry.ref)].reverse();

  const view = saveQuestionSiteAttributionView(trackedQuestion, selected);
  assert.deepEqual(
    extractVisibleAttribution(view),
    expectedVisibleAttribution(question, selected),
  );
  // Building a lookup map plus describeSaveQuestionSiteAttribution reads each item a small constant number of times.
  assert.ok(
    itemReads <= question.items.length * 5,
    `expected linear item reads, got ${itemReads} for ${question.items.length} items`,
  );
});

test("rendered form attribution indexes track checkboxes including after an invalid submission without writing", async () => {
  const candidates = makeCandidates();
  const question = makeQuestion(candidates, [
    candidates[0].ref,
    candidates[1].ref,
  ]);

  const initial = formAttributionSnapshot(saveQuestionView(question));
  assert.deepEqual(initial.checkedPositions, [0, 1]);
  assert.deepEqual(initial.visibleItemIndexes, initial.expectedVisibleIndexes);
  assert.ok(initial.visibleGroups.length > 0);

  let writes = 0;
  const failIfWritten = async () => {
    writes++;
    throw new Error("put must not be called for invalid submissions");
  };

  const invalidNameSubmission = await submitSaveQuestion(
    question,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["invalid name with spaces!"],
      selected: ["2", "4"],
    },
    failIfWritten,
  );
  assert.equal(invalidNameSubmission.result.status, "invalid");
  assert.equal(writes, 0);

  const afterInvalidName = formAttributionSnapshot(invalidNameSubmission.view);
  assert.deepEqual(afterInvalidName.checkedPositions, [2, 4]);
  assert.deepEqual(
    afterInvalidName.visibleItemIndexes,
    afterInvalidName.expectedVisibleIndexes,
  );

  const invalidIndexSubmission = await submitSaveQuestion(
    question,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["valid-name"],
      selected: ["1", "999"],
    },
    failIfWritten,
  );
  assert.equal(invalidIndexSubmission.result.status, "invalid");
  assert.equal(writes, 0);

  const afterInvalidIndex = formAttributionSnapshot(
    invalidIndexSubmission.view,
  );
  assert.deepEqual(afterInvalidIndex.checkedPositions, [1]);
  assert.deepEqual(
    afterInvalidIndex.visibleItemIndexes,
    afterInvalidIndex.expectedVisibleIndexes,
  );

  const emptySelectionSubmission = await submitSaveQuestion(
    question,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["valid-name"],
      selected: [],
    },
    failIfWritten,
  );
  assert.equal(emptySelectionSubmission.result.status, "invalid");
  assert.equal(writes, 0);

  const afterEmpty = formAttributionSnapshot(emptySelectionSubmission.view);
  assert.deepEqual(afterEmpty.checkedPositions, []);
  assert.deepEqual(afterEmpty.visibleItemIndexes, new Set());
  assert.deepEqual(afterEmpty.visibleGroups, []);
});
