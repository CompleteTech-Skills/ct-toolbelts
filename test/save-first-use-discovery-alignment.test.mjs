import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { SAVE_QUESTION_ACTION } from "../packages/picker/src/save-belt-screen.ts";
import {
  describeSaveQuestionFirstUse,
  saveQuestionFirstUseContextView,
  submitSaveQuestionWithFirstUseContext,
} from "../packages/picker/src/save-question-first-use-context.ts";
import {
  renderSaveQuestionProvenanceReview,
  summarizeSaveQuestionProvenance,
} from "../packages/picker/src/save-question-provenance-review.ts";

const USED_REF = { kind: "skill", id: "skill:guide-alpha" };
const UNUSED_REF = { kind: "skill", id: "skill:guide-beta" };
const TOOL_REF = { kind: "tool", id: "tool:docs" };

const USED_SKILL = {
  kind: "skill",
  name: "guide-check",
  repo: "github.com/example/guides-alpha",
  path: "skills/guide-alpha",
  commit: "a".repeat(40),
  found_on: ["skills.sh", "skillsmp"],
};

const UNUSED_SKILL = {
  kind: "skill",
  name: "guide-check-neighbor",
  repo: "github.com/example/guides-beta",
  path: "skills/guide-beta",
  commit: "b".repeat(40),
  found_on: ["skillsmp", "agentskill.sh"],
};

const DOCS_TOOL = {
  kind: "tool",
  server: "docs-server",
  package: "npm:@example/docs-server@1.2.3",
  tools: [
    {
      name: "search_docs",
      fingerprint: `sha256:${"1".repeat(64)}`,
    },
  ],
};

function makeFixture() {
  const events = [
    {
      type: "load",
      item: USED_REF,
      cause: "user",
      time: "2026-12-30T10:00:00.000Z",
      round: 1,
    },
    {
      type: "load",
      item: UNUSED_REF,
      cause: "automatic",
      time: "2026-12-30T10:00:01.000Z",
      round: 1,
    },
    {
      type: "load",
      item: TOOL_REF,
      cause: "user",
      time: "2026-12-30T10:00:02.000Z",
      round: 1,
    },
    {
      type: "use",
      item: USED_REF,
      time: "2026-12-30T10:00:03.000Z",
      round: 1,
    },
  ];
  const question = buildSaveQuestion({
    candidates: [
      { ref: USED_REF, item: USED_SKILL },
      { ref: UNUSED_REF, item: UNUSED_SKILL },
      { ref: TOOL_REF, item: DOCS_TOOL },
    ],
    events,
    job: "Guide review",
    takenNames: [],
  });
  return { question, events };
}

function createRecorder() {
  const calls = [];
  async function put(text, origin) {
    calls.push({ text, origin });
    const parsed = readBelt(text, "local");
    if (!parsed.ok) {
      return { status: "invalid", problems: parsed.problems };
    }
    return {
      status: "stored",
      entry: {
        id: "e".repeat(64),
        origin,
        storedAt: "2026-12-30T10:05:00.000Z",
        name: parsed.belt.name,
        version: parsed.belt.version,
        text,
      },
    };
  }
  return { calls, put };
}

function selectedSkillNames(firstUseContext) {
  return firstUseContext.items
    .filter((item) => item.selected && item.ref.kind === "skill")
    .map((item) => item.label);
}

test("first-use explanation and discovery review stay aligned when switching to the unused neighbor", () => {
  const { question, events } = makeFixture();
  const snapshotQuestion = structuredClone(question);
  const snapshotEvents = structuredClone(events);

  // Initial defaults: only the used skill is checked and summarized.
  const initialFirstUse = describeSaveQuestionFirstUse(question, events);
  const initialProvenance = summarizeSaveQuestionProvenance(question);

  assert.deepEqual(
    selectedSkillNames(initialFirstUse),
    initialProvenance.skills.map((skill) => skill.name),
  );
  assert.deepEqual(
    initialFirstUse.items.map((item) => ({
      id: item.ref.id,
      initiallyChecked: item.initiallyChecked,
      selected: item.selected,
      status: item.status,
      firstUseRound: item.firstUseRound,
    })),
    [
      {
        id: USED_REF.id,
        initiallyChecked: true,
        selected: true,
        status: "used-selected",
        firstUseRound: 1,
      },
      {
        id: UNUSED_REF.id,
        initiallyChecked: false,
        selected: false,
        status: "unused-unselected",
        firstUseRound: null,
      },
      {
        id: TOOL_REF.id,
        initiallyChecked: false,
        selected: false,
        status: "unused-unselected",
        firstUseRound: null,
      },
    ],
  );
  assert.deepEqual(initialProvenance, {
    skills: [
      {
        name: USED_SKILL.name,
        repo: USED_SKILL.repo,
        folder: USED_SKILL.path,
        foundOn: ["skills.sh", "skillsmp"],
        discoveryKnown: true,
      },
    ],
    toolCount: 0,
    trustImplied: false,
  });

  // Draft edit: deselect the used skill and select its unused neighbor plus the tool.
  const draftSelected = [UNUSED_REF, TOOL_REF];
  const draftFirstUse = describeSaveQuestionFirstUse(question, events, {
    name: "neighbor-draft",
    selected: draftSelected,
  });
  const draftProvenance = summarizeSaveQuestionProvenance(
    question,
    draftSelected,
  );

  assert.deepEqual(
    selectedSkillNames(draftFirstUse),
    draftProvenance.skills.map((skill) => skill.name),
  );
  assert.deepEqual(
    draftFirstUse.items.map((item) => ({
      id: item.ref.id,
      initiallyChecked: item.initiallyChecked,
      selected: item.selected,
      status: item.status,
      firstUseRound: item.firstUseRound,
      description: item.description,
    })),
    [
      {
        id: USED_REF.id,
        initiallyChecked: true,
        selected: false,
        status: "used-deselected",
        firstUseRound: 1,
        description:
          "Used in this session (first used in round 1) — deselected",
      },
      {
        id: UNUSED_REF.id,
        initiallyChecked: false,
        selected: true,
        status: "unused-selected",
        firstUseRound: null,
        description: "Unused in this session — manually checked",
      },
      {
        id: TOOL_REF.id,
        initiallyChecked: false,
        selected: true,
        status: "unused-selected",
        firstUseRound: null,
        description: "Unused in this session — manually checked",
      },
    ],
  );

  // Only the selected neighbor's folder supplies discovery sites.
  assert.deepEqual(draftProvenance, {
    skills: [
      {
        name: UNUSED_SKILL.name,
        repo: UNUSED_SKILL.repo,
        folder: UNUSED_SKILL.path,
        foundOn: ["skillsmp", "agentskill.sh"],
        discoveryKnown: true,
      },
    ],
    toolCount: 1,
    trustImplied: false,
  });

  const renderedProvenance = JSON.stringify(
    renderSaveQuestionProvenanceReview(question, draftSelected),
  );
  assert.match(renderedProvenance, /Folder: skills\/guide-beta/);
  assert.match(renderedProvenance, /Found on: skillsmp, agentskill\.sh/);
  assert.doesNotMatch(renderedProvenance, /skills\/guide-alpha/);
  assert.doesNotMatch(renderedProvenance, /skills\.sh/);
  assert.match(renderedProvenance, /Discovery labels do not imply trust\./);

  // Inputs remain unmutated and returned views are frozen.
  assert.deepEqual(question, snapshotQuestion);
  assert.deepEqual(events, snapshotEvents);
  assert.deepEqual(draftSelected, [UNUSED_REF, TOOL_REF]);
  assert.ok(Object.isFrozen(draftFirstUse));
  assert.ok(Object.isFrozen(draftProvenance));
});

test("first-use evidence remains historical even if the neighbor is used later or lacks sites", () => {
  const { question, events } = makeFixture();
  const eventsWithLaterUse = [
    ...events,
    {
      type: "use",
      item: UNUSED_REF,
      time: "2026-12-30T10:02:00.000Z",
      round: 2,
    },
  ];
  const draftSelected = [UNUSED_REF];

  const firstUse = describeSaveQuestionFirstUse(question, eventsWithLaterUse, {
    selected: draftSelected,
  });
  assert.equal(firstUse.items[0].initiallyChecked, true);
  assert.equal(firstUse.items[0].selected, false);
  assert.equal(firstUse.items[0].firstUseRound, 1);
  assert.equal(firstUse.items[0].status, "used-deselected");
  assert.equal(firstUse.items[1].initiallyChecked, false);
  assert.equal(firstUse.items[1].selected, true);
  assert.equal(firstUse.items[1].firstUseRound, null);
  assert.equal(firstUse.items[1].status, "unused-selected");

  // If the selected neighbor has no discovery sites, it never borrows the used skill's sites.
  const withoutSites = structuredClone(question);
  delete withoutSites.items[1].item.found_on;
  const provenance = summarizeSaveQuestionProvenance(
    withoutSites,
    draftSelected,
  );
  assert.deepEqual(provenance.skills, [
    {
      name: UNUSED_SKILL.name,
      repo: UNUSED_SKILL.repo,
      folder: UNUSED_SKILL.path,
      foundOn: [],
      discoveryKnown: false,
    },
  ]);
  assert.equal(provenance.trustImplied, false);
});

test("not now makes no write and explicit save writes only the selected folder and sites", async () => {
  const { question, events } = makeFixture();
  const recorder = createRecorder();
  const draftSelected = [UNUSED_REF, TOOL_REF];

  // Reviewing and rendering both explanations never invokes the recorder.
  const beforeFirstUse = describeSaveQuestionFirstUse(question, events, {
    name: "neighbor-draft",
    selected: draftSelected,
  });
  const beforeProvenance = summarizeSaveQuestionProvenance(
    question,
    draftSelected,
  );
  renderPage(
    saveQuestionFirstUseContextView(question, events, {
      name: "neighbor-draft",
      selected: draftSelected,
    }),
  );
  renderSaveQuestionProvenanceReview(question, draftSelected);
  assert.equal(recorder.calls.length, 0);

  // Choosing "not now" never invokes the recorder even with edited selection.
  const declined = await submitSaveQuestionWithFirstUseContext(
    question,
    events,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["not-now"],
      name: ["neighbor-draft"],
      selected: ["1", "2"],
    },
    recorder.put,
  );
  assert.equal(declined.result.status, "not-saved");
  assert.equal(recorder.calls.length, 0);

  // Explicit save writes only the selected neighbor skill folder/sites and tool.
  const saved = await submitSaveQuestionWithFirstUseContext(
    question,
    events,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["neighbor-draft"],
      selected: ["1", "2"],
    },
    recorder.put,
  );
  assert.equal(saved.result.status, "saved");
  assert.equal(recorder.calls.length, 1);
  assert.equal(recorder.calls[0].origin, "saved");

  const parsed = readBelt(recorder.calls[0].text, "local");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.belt.name, "neighbor-draft");
  assert.deepEqual(parsed.belt.items, [UNUSED_SKILL, DOCS_TOOL]);
  assert.doesNotMatch(recorder.calls[0].text, /skills\/guide-alpha/);
  assert.doesNotMatch(recorder.calls[0].text, /skills\.sh/);

  // Historical first-use evidence and provenance summary are unchanged after save.
  assert.deepEqual(
    describeSaveQuestionFirstUse(question, events, {
      name: "neighbor-draft",
      selected: draftSelected,
    }),
    beforeFirstUse,
  );
  assert.deepEqual(
    summarizeSaveQuestionProvenance(question, draftSelected),
    beforeProvenance,
  );
});
