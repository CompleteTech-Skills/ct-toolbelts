import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { createRoundSaveDialog } from "../packages/picker/src/round-save-dialog.ts";
import {
  SAVE_QUESTION_ACTION,
  saveQuestionView,
} from "../packages/picker/src/save-belt-screen.ts";
import {
  applySaveSelectionMixedGroupState,
  saveSelectionMixedGroupStateView,
  summarizeSaveSelectionMixedGroups,
} from "../packages/picker/src/save-selection-mixed-group-state.ts";

const TIME = "2026-12-30T10:00:00.000Z";
const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const FP_ALPHA_LOOKUP = `sha256:${"1".repeat(64)}`;
const FP_ALPHA_INSPECT = `sha256:${"2".repeat(64)}`;
const FP_BETA_LOOKUP = `sha256:${"3".repeat(64)}`;

const SKILL_REPO = "github.com/example/skills";
const ALPHA_PACKAGE = "npm:@example/alpha@1.0.0";
const BETA_PACKAGE = "npm:@example/beta@2.0.0";

function makeQuestion() {
  const candidates = [
    {
      ref: { kind: "skill", id: "skill:used" },
      item: {
        kind: "skill",
        name: "used-skill",
        repo: SKILL_REPO,
        path: "skills/used",
        commit: COMMIT_A,
      },
    },
    {
      ref: { kind: "skill", id: "skill:unused" },
      item: {
        kind: "skill",
        name: "unused-skill",
        repo: SKILL_REPO,
        path: "skills/unused",
        commit: COMMIT_B,
      },
    },
    {
      ref: { kind: "tool", id: "tool:alpha:lookup" },
      item: {
        kind: "tool",
        server: "alpha",
        package: ALPHA_PACKAGE,
        tools: [{ name: "lookup", fingerprint: FP_ALPHA_LOOKUP }],
      },
    },
    {
      ref: { kind: "tool", id: "tool:alpha:inspect" },
      item: {
        kind: "tool",
        server: "alpha",
        package: ALPHA_PACKAGE,
        tools: [{ name: "inspect", fingerprint: FP_ALPHA_INSPECT }],
      },
    },
    {
      ref: { kind: "tool", id: "tool:beta:lookup" },
      item: {
        kind: "tool",
        server: "beta",
        package: BETA_PACKAGE,
        tools: [{ name: "lookup", fingerprint: FP_BETA_LOOKUP }],
      },
    },
  ];
  return buildSaveQuestion({
    candidates,
    events: [
      { type: "use", item: candidates[0].ref, time: TIME, round: 1 },
      { type: "use", item: candidates[2].ref, time: TIME, round: 1 },
      { type: "use", item: candidates[4].ref, time: TIME, round: 1 },
    ],
    job: "mixed group belt",
    takenNames: [],
  });
}

function selectedIndexes(question, selectedRefs) {
  const keys = new Set(selectedRefs.map((ref) => `${ref.kind}\0${ref.id}`));
  return question.items.flatMap((item, index) =>
    keys.has(`${item.ref.kind}\0${item.ref.id}`) ? [String(index)] : [],
  );
}

function makeFormValues(question, draft, choice, name = "mixed-group-belt") {
  return {
    action: [SAVE_QUESTION_ACTION],
    choice: [choice],
    name: [name],
    selected: selectedIndexes(question, draft.selected),
  };
}

function makeInMemoryLibrary(writes) {
  return {
    async put(text, origin) {
      writes.push({ text, origin });
      const parsed = readBelt(text, origin);
      assert.equal(parsed.ok, true);
      return {
        status: "stored",
        entry: {
          id: `saved-${writes.length}`,
          origin,
          storedAt: TIME,
          name: parsed.belt.name,
          version: parsed.belt.version,
          text,
        },
      };
    },
  };
}

function countSavedMembers(items) {
  const counts = new Map();
  let total = 0;
  for (const item of items) {
    if (item.kind === "skill") {
      counts.set("skills", (counts.get("skills") ?? 0) + 1);
      total += 1;
    } else {
      const id = `server:${item.server}`;
      counts.set(id, (counts.get(id) ?? 0) + item.tools.length);
      total += item.tools.length;
    }
  }
  return { total, counts };
}

function buildEditedDraft(question) {
  const initialSummary = summarizeSaveSelectionMixedGroups(question);
  assert.deepEqual(initialSummary, {
    selectedCount: 3,
    totalCount: 5,
    groups: [
      {
        id: "skills",
        label: "Skills",
        selectedCount: 1,
        totalCount: 2,
        usedUncheckedCount: 0,
      },
      {
        id: "server:alpha",
        label: "alpha tools",
        selectedCount: 1,
        totalCount: 2,
        usedUncheckedCount: 0,
      },
      {
        id: "server:beta",
        label: "beta tools",
        selectedCount: 1,
        totalCount: 1,
        usedUncheckedCount: 0,
      },
    ],
  });

  // Switch individual skill member from used to unused so the mixed state shows an unchecked used member.
  const swappedSkillDraft = {
    name: "mixed-group-belt",
    selected: [
      question.items[1].ref,
      question.items[2].ref,
      question.items[4].ref,
    ],
  };
  assert.deepEqual(
    summarizeSaveSelectionMixedGroups(question, swappedSkillDraft).groups[0],
    {
      id: "skills",
      label: "Skills",
      selectedCount: 1,
      totalCount: 2,
      usedUncheckedCount: 1,
    },
  );

  // Switch the unused alpha tool on so server:alpha becomes fully selected.
  const alphaFullDraft = {
    ...swappedSkillDraft,
    selected: [...swappedSkillDraft.selected, question.items[3].ref],
  };
  const alphaFullSummary = summarizeSaveSelectionMixedGroups(
    question,
    alphaFullDraft,
  );
  assert.equal(alphaFullSummary.selectedCount, 4);
  assert.deepEqual(
    alphaFullSummary.groups.find((group) => group.id === "server:alpha"),
    {
      id: "server:alpha",
      label: "alpha tools",
      selectedCount: 2,
      totalCount: 2,
      usedUncheckedCount: 0,
    },
  );

  // Clear the skills group using the keyboard group action on the same draft.
  const clearedSkills = applySaveSelectionMixedGroupState(
    question,
    {
      "save-selection-group": ["skills:clear"],
      selected: selectedIndexes(question, alphaFullDraft.selected),
      name: [alphaFullDraft.name],
    },
    alphaFullDraft,
  );
  assert.ok(clearedSkills);
  assert.equal(clearedSkills.state.name, "mixed-group-belt");
  assert.equal(
    clearedSkills.announcement,
    "Skills: 0 of 2 selected. 1 used member is unchecked. 3 of 5 items selected overall.",
  );

  return clearedSkills.state;
}

test("mixed-group summary matches exact pins and server membership saved by createRoundSaveDialog", async () => {
  const question = makeQuestion();
  const finalDraft = buildEditedDraft(question);
  const finalSummary = summarizeSaveSelectionMixedGroups(question, finalDraft);
  assert.deepEqual(finalSummary, {
    selectedCount: 3,
    totalCount: 5,
    groups: [
      {
        id: "skills",
        label: "Skills",
        selectedCount: 0,
        totalCount: 2,
        usedUncheckedCount: 1,
      },
      {
        id: "server:alpha",
        label: "alpha tools",
        selectedCount: 2,
        totalCount: 2,
        usedUncheckedCount: 0,
      },
      {
        id: "server:beta",
        label: "beta tools",
        selectedCount: 1,
        totalCount: 1,
        usedUncheckedCount: 0,
      },
    ],
  });

  const html = renderPage(
    saveSelectionMixedGroupStateView(question, finalDraft),
  );
  assert.match(html, /3 of 5 items selected overall\./);
  assert.match(html, /Skills: 0 of 2 selected; 1 used member is unchecked\./);
  assert.match(
    html,
    /alpha tools: 2 of 2 selected; 0 used members are unchecked\./,
  );
  assert.match(
    html,
    /beta tools: 1 of 1 selected; 0 used members are unchecked\./,
  );

  const writes = [];
  const dialog = createRoundSaveDialog({
    library: makeInMemoryLibrary(writes),
    prompt(view, shownQuestion) {
      assert.equal(shownQuestion, question);
      const initialViewHtml = renderPage(view);
      assert.match(initialViewHtml, /name="choice" value="save"/);
      assert.deepEqual(view.body, saveQuestionView(question).body);
      return makeFormValues(question, finalDraft, "save");
    },
  });

  const eligible = question.items.map((item) => item.ref);
  const answer = await dialog.present(question, eligible);
  assert.deepEqual(answer, {
    choice: "save",
    name: "mixed-group-belt",
    selected: [
      question.items[2].ref,
      question.items[3].ref,
      question.items[4].ref,
    ],
  });
  await dialog.onAnswer(question, answer);

  assert.equal(writes.length, 1);
  assert.equal(writes[0].origin, "saved");
  const parsed = readBelt(writes[0].text, "local");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.belt.name, "mixed-group-belt");

  assert.deepEqual(parsed.belt.items, [
    {
      kind: "tool",
      server: "alpha",
      package: ALPHA_PACKAGE,
      tools: [
        { name: "lookup", fingerprint: FP_ALPHA_LOOKUP },
        { name: "inspect", fingerprint: FP_ALPHA_INSPECT },
      ],
    },
    {
      kind: "tool",
      server: "beta",
      package: BETA_PACKAGE,
      tools: [{ name: "lookup", fingerprint: FP_BETA_LOOKUP }],
    },
  ]);

  const savedCounts = countSavedMembers(parsed.belt.items);
  assert.equal(savedCounts.total, finalSummary.selectedCount);
  for (const group of finalSummary.groups) {
    assert.equal(savedCounts.counts.get(group.id) ?? 0, group.selectedCount);
  }
});

test("switching skills to fully selected and clearing server:alpha commits exact pins for skills and beta", async () => {
  const question = makeQuestion();
  const skillsFullDraft = {
    name: "skills-and-beta",
    selected: [
      question.items[0].ref,
      question.items[1].ref,
      question.items[2].ref,
      question.items[4].ref,
    ],
  };
  const clearedAlpha = applySaveSelectionMixedGroupState(
    question,
    {
      "save-selection-group": ["server:alpha:clear"],
      selected: selectedIndexes(question, skillsFullDraft.selected),
      name: [skillsFullDraft.name],
    },
    skillsFullDraft,
  );
  assert.ok(clearedAlpha);

  const summary = summarizeSaveSelectionMixedGroups(
    question,
    clearedAlpha.state,
  );
  assert.deepEqual(summary, {
    selectedCount: 3,
    totalCount: 5,
    groups: [
      {
        id: "skills",
        label: "Skills",
        selectedCount: 2,
        totalCount: 2,
        usedUncheckedCount: 0,
      },
      {
        id: "server:alpha",
        label: "alpha tools",
        selectedCount: 0,
        totalCount: 2,
        usedUncheckedCount: 1,
      },
      {
        id: "server:beta",
        label: "beta tools",
        selectedCount: 1,
        totalCount: 1,
        usedUncheckedCount: 0,
      },
    ],
  });

  const writes = [];
  const dialog = createRoundSaveDialog({
    library: makeInMemoryLibrary(writes),
    prompt() {
      return makeFormValues(
        question,
        clearedAlpha.state,
        "save",
        "skills-and-beta",
      );
    },
  });

  const eligible = question.items.map((item) => item.ref);
  const answer = await dialog.present(question, eligible);
  await dialog.onAnswer(question, answer);

  assert.equal(writes.length, 1);
  const parsed = readBelt(writes[0].text, "local");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.belt.name, "skills-and-beta");
  assert.deepEqual(parsed.belt.items, [
    {
      kind: "skill",
      name: "used-skill",
      repo: SKILL_REPO,
      path: "skills/used",
      commit: COMMIT_A,
    },
    {
      kind: "skill",
      name: "unused-skill",
      repo: SKILL_REPO,
      path: "skills/unused",
      commit: COMMIT_B,
    },
    {
      kind: "tool",
      server: "beta",
      package: BETA_PACKAGE,
      tools: [{ name: "lookup", fingerprint: FP_BETA_LOOKUP }],
    },
  ]);

  const savedCounts = countSavedMembers(parsed.belt.items);
  assert.equal(savedCounts.total, summary.selectedCount);
  for (const group of summary.groups) {
    assert.equal(savedCounts.counts.get(group.id) ?? 0, group.selectedCount);
  }
});

test("dismissal and not-now from the same mixed-group draft perform no writes", async () => {
  for (const scenario of [
    { name: "dismissal", response: () => null },
    {
      name: "not-now",
      response: (question, draft) => makeFormValues(question, draft, "not-now"),
    },
  ]) {
    const question = makeQuestion();
    const draft = buildEditedDraft(question);
    const writes = [];
    const dialog = createRoundSaveDialog({
      library: makeInMemoryLibrary(writes),
      prompt() {
        return scenario.response(question, draft);
      },
    });

    const eligible = question.items.map((item) => item.ref);
    const answer = await dialog.present(question, eligible);
    assert.deepEqual(answer, { choice: "not-now" }, scenario.name);
    await dialog.onAnswer(question, answer);
    assert.equal(writes.length, 0, scenario.name);
  }
});

test("project opt-out from the same mixed-group draft performs no writes", async () => {
  const question = makeQuestion();
  const draft = buildEditedDraft(question);
  const writes = [];
  const dialog = createRoundSaveDialog({
    library: makeInMemoryLibrary(writes),
    prompt() {
      return makeFormValues(question, draft, "never-in-project");
    },
  });

  const eligible = question.items.map((item) => item.ref);
  const answer = await dialog.present(question, eligible);
  assert.deepEqual(answer, { choice: "never-in-project" });
  await dialog.onAnswer(question, answer);
  assert.equal(writes.length, 0);
});
