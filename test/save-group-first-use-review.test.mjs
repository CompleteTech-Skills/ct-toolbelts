import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import { SAVE_QUESTION_ACTION } from "../packages/picker/src/save-belt-screen.ts";
import {
  describeSaveQuestionFirstUse,
  saveQuestionFirstUseContextView,
  submitSaveQuestionWithFirstUseContext,
} from "../packages/picker/src/save-question-first-use-context.ts";
import {
  applySaveSelectionKeyboardGroup,
  SAVE_SELECTION_GROUP_FIELD,
} from "../packages/picker/src/save-selection-keyboard-groups.ts";
import { summarizeSaveSelectionMixedGroups } from "../packages/picker/src/save-selection-mixed-group-state.ts";
import { summarizeSaveSelection } from "../packages/picker/src/save-selection-review-summary.ts";

const time = "2026-12-30T10:00:00.000Z";

function tool(server, name, digit) {
  return {
    ref: { kind: "tool", id: `${server}/${name}` },
    item: {
      kind: "tool",
      server,
      package: `npm:@example/${server}@1.0.0`,
      tools: [{ name, fingerprint: `sha256:${digit.repeat(64)}` }],
    },
  };
}

function elements(nodes) {
  return nodes.flatMap((node) =>
    typeof node === "string" ? [] : [node, ...elements(node.children)],
  );
}

// Submit the checks shown beside the explanations, in form order.
function review(question, events, state = {}) {
  const context = describeSaveQuestionFirstUse(question, events, state);
  const nodes = elements(
    saveQuestionFirstUseContextView(question, events, state).body,
  );
  const checks = nodes.filter((node) => node.attrs.name === "selected");
  assert.equal(checks.length, question.items.length);
  for (const [index, { attrs }] of checks.entries()) {
    const item = context.items[index];
    assert.equal(attrs.value, String(index));
    assert.equal(attrs.checked === true, item.selected, item.label);
    const description = nodes.find(
      (node) => node.attrs.id === attrs["aria-describedby"],
    );
    assert.ok(description, item.label);
    assert.deepEqual(description.children, [item.description], item.label);
  }
  return {
    items: context.items,
    summary: summarizeSaveSelection(question, state.selected),
    selected: checks
      .filter(({ attrs }) => attrs.checked)
      .map(({ attrs }) => attrs.value),
  };
}

function sessionFixture() {
  const skill = {
    ref: { kind: "skill", id: "review" },
    item: {
      kind: "skill",
      name: "review",
      repo: "github.com/example/skills",
      path: "skills/review",
      commit: "a".repeat(40),
    },
  };
  const docsFind = tool("docs", "find", "1");
  const docsLookup = tool("docs", "lookup", "2");
  const docsPreview = tool("docs", "preview", "3");
  const issuesLookup = tool("issues", "lookup", "4");
  const issuesFind = tool("issues", "find", "5");
  const candidates = [
    skill,
    docsFind,
    docsLookup,
    issuesLookup,
    issuesFind,
    docsPreview,
  ];
  const events = [
    ...candidates.map(({ ref }) => ({
      type: "load",
      item: ref,
      cause: "user",
      time,
      round: 1,
    })),
    { type: "use", item: skill.ref, time, round: 1 },
    { type: "round-end", time, round: 1 },
    { type: "use", item: docsFind.ref, time, round: 2 },
    { type: "round-end", time, round: 2 },
    { type: "use", item: issuesLookup.ref, time, round: 3 },
  ];
  return {
    candidates,
    events,
    skill,
    docsFind,
    docsLookup,
    docsPreview,
    issuesLookup,
  };
}

test("server selection and a manual override change the saved tools but preserve first use", async () => {
  const {
    candidates,
    events,
    skill,
    docsFind,
    docsLookup,
    docsPreview,
    issuesLookup,
  } = sessionFixture();
  const history = structuredClone(events);
  const question = buildSaveQuestion({
    candidates,
    events,
    job: "Review docs",
    takenNames: [],
  });
  const defaults = structuredClone(question);
  const writes = [];
  async function put(text, origin) {
    writes.push({ text, origin });
    const { name, version } = JSON.parse(text);
    return {
      status: "stored",
      entry: {
        id: "f".repeat(64),
        name,
        version,
        text,
        origin,
        storedAt: time,
      },
    };
  }

  const submit = (values) =>
    submitSaveQuestionWithFirstUseContext(question, events, values, put);

  const initial = review(question, events);
  assert.deepEqual(
    question.items.filter(({ checked }) => checked).map(({ ref }) => ref),
    history.filter(({ type }) => type === "use").map(({ item }) => item),
  );
  assert.deepEqual(initial.selected, ["0", "1", "3"]);
  assert.deepEqual(
    initial.items.map(({ firstUseRound }) => firstUseRound),
    [1, 2, null, 3, null, null],
  );
  assert.equal(initial.summary.hasChanges, false);

  const groupForm = {
    action: [SAVE_QUESTION_ACTION],
    name: ["custom-review"],
    selected: initial.selected,
    [SAVE_SELECTION_GROUP_FIELD]: ["server:docs:select"],
  };
  const change = applySaveSelectionKeyboardGroup(question, groupForm);
  assert.ok(change);
  assert.equal(
    change.announcement,
    "docs tools: 3 of 3 selected. 5 of 6 items selected overall.",
  );
  assert.equal((await submit(groupForm)).result.status, "not-saved");
  assert.deepEqual(writes, []);
  const grouped = review(question, events, change.state);
  assert.deepEqual(grouped.selected, ["0", "1", "2", "3", "5"]);
  assert.equal(grouped.summary.selectedCount, 5);
  assert.deepEqual(grouped.summary.leftOut, []);
  assert.deepEqual(
    grouped.summary.included.map(({ ref }) => ref),
    [docsLookup.ref, docsPreview.ref],
  );
  assert.deepEqual(
    grouped.items.map(({ status }) => status),
    [
      "used-selected",
      "used-selected",
      "unused-selected",
      "used-selected",
      "unused-unselected",
      "unused-selected",
    ],
  );

  // Uncheck the previously used tool while keeping the two newly checked tools.
  const draft = {
    name: change.state.name,
    selected: change.state.selected.filter((ref) => ref.id !== docsFind.ref.id),
  };
  const edited = review(question, events, draft);
  assert.deepEqual(edited.selected, ["0", "2", "3", "5"]);
  const { summary } = edited;
  assert.equal(summary.initialCheckedCount, 3);
  assert.equal(summary.selectedCount, 4);
  assert.equal(summary.skillCount, 1);
  assert.equal(summary.toolCount, 3);
  assert.deepEqual(summary.serverGroups, [
    { server: "docs", toolCount: 2, tools: ["lookup", "preview"] },
    { server: "issues", toolCount: 1, tools: ["lookup"] },
  ]);
  assert.deepEqual(summary.leftOut, [
    { ref: docsFind.ref, label: "docs/find" },
  ]);
  assert.deepEqual(summary.included, grouped.summary.included);
  const { groups } = summarizeSaveSelectionMixedGroups(question, draft);
  assert.deepEqual(
    groups.map(({ id, selectedCount, usedUncheckedCount }) => [
      id,
      selectedCount,
      usedUncheckedCount,
    ]),
    [
      ["skills", 1, 0],
      ["server:docs", 2, 1],
      ["server:issues", 1, 0],
    ],
  );
  for (const { items } of [initial, grouped, edited]) {
    for (const [index, item] of items.entries()) {
      assert.deepEqual(item.ref, candidates[index].ref);
      assert.equal(item.initiallyChecked, defaults.items[index].checked);
      assert.equal(item.firstUseRound, initial.items[index].firstUseRound);
    }
  }
  assert.deepEqual(
    edited.items.map(({ status, description }) => [status, description]),
    [
      ["used-selected", "Used in this session (first used in round 1)"],
      [
        "used-deselected",
        "Used in this session (first used in round 2) — deselected",
      ],
      ["unused-selected", "Unused in this session — manually checked"],
      ["used-selected", "Used in this session (first used in round 3)"],
      ["unused-unselected", "Unused in this session"],
      ["unused-selected", "Unused in this session — manually checked"],
    ],
  );

  assert.deepEqual(writes, []);
  const form = {
    action: [SAVE_QUESTION_ACTION],
    name: [draft.name],
    selected: edited.selected,
  };
  assert.equal(
    (await submit({ ...form, choice: ["not-now"] })).result.status,
    "not-saved",
  );
  assert.deepEqual(writes, []);
  assert.deepEqual(question, defaults);
  assert.deepEqual(events, history);

  const saved = await submit({ ...form, choice: ["save"] });
  assert.equal(saved.result.status, "saved");
  assert.equal(writes.length, 1);
  assert.equal(writes[0].origin, "saved");
  const parsed = readBelt(writes[0].text, "local");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.belt.name, "custom-review");
  assert.deepEqual(parsed.belt.items, [
    skill.item,
    {
      ...docsLookup.item,
      tools: [...docsLookup.item.tools, ...docsPreview.item.tools],
    },
    issuesLookup.item,
  ]);
  assert.deepEqual(question, defaults);
  assert.deepEqual(events, history);
});
