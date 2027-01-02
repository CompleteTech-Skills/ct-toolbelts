import assert from "node:assert/strict";
import test from "node:test";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";
import {
  SAVE_QUESTION_ACTION,
  saveQuestionAnswer,
  submitSaveQuestion,
} from "../packages/picker/src/save-belt-screen.ts";
import {
  findSaveReviewPinCollisions,
  saveReviewPinCollisionsSection,
  saveReviewPinCollisionsView,
} from "../packages/picker/src/save-review-pin-collisions.ts";
import {
  saveSelectionReviewSummary,
  summarizeSaveSelection,
} from "../packages/picker/src/save-selection-review-summary.ts";

const TIME = "2026-12-30T10:00:00.000Z";
const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const FP_ALPHA_1 = `sha256:${"1".repeat(64)}`;
const FP_ALPHA_2 = `sha256:${"2".repeat(64)}`;
const FP_BETA_1 = `sha256:${"3".repeat(64)}`;

const SKILL_USED_REF = { kind: "skill", id: "skill:team-a/docs-check" };
const SKILL_UNUSED_REF = { kind: "skill", id: "skill:team-b/docs-check" };
const TOOL_ALPHA_USED_REF = {
  kind: "tool",
  id: "tool:alpha-tools/check_links",
};
const TOOL_BETA_UNUSED_REF = {
  kind: "tool",
  id: "tool:beta-tools/check_links",
};

function buildFixtureQuestion() {
  return buildSaveQuestion({
    candidates: [
      {
        ref: SKILL_USED_REF,
        item: {
          kind: "skill",
          name: "docs-check",
          repo: "github.com/example/skills",
          path: "skills/team-a/docs-check",
          commit: COMMIT_A,
        },
      },
      {
        ref: SKILL_UNUSED_REF,
        item: {
          kind: "skill",
          name: "docs-check",
          repo: "github.com/example/skills",
          path: "skills/team-b/docs-check",
          commit: COMMIT_B,
        },
      },
      {
        ref: TOOL_ALPHA_USED_REF,
        item: {
          kind: "tool",
          server: "alpha-tools",
          package: "npm:@example/alpha-tools@1.0.0",
          tools: [{ name: "check_links", fingerprint: FP_ALPHA_1 }],
        },
      },
      {
        ref: TOOL_BETA_UNUSED_REF,
        item: {
          kind: "tool",
          server: "beta-tools",
          package: "npm:@example/beta-tools@2.0.0",
          tools: [{ name: "check_links", fingerprint: FP_BETA_1 }],
        },
      },
    ],
    events: [
      {
        type: "load",
        item: SKILL_USED_REF,
        cause: "user",
        time: TIME,
        round: 1,
      },
      { type: "use", item: SKILL_USED_REF, time: TIME, round: 1 },
      {
        type: "load",
        item: SKILL_UNUSED_REF,
        cause: "automatic",
        time: TIME,
        round: 1,
      },
      {
        type: "load",
        item: TOOL_ALPHA_USED_REF,
        cause: "user",
        time: TIME,
        round: 1,
      },
      { type: "use", item: TOOL_ALPHA_USED_REF, time: TIME, round: 1 },
      {
        type: "load",
        item: TOOL_BETA_UNUSED_REF,
        cause: "automatic",
        time: TIME,
        round: 1,
      },
    ],
    job: "Docs check",
    takenNames: ["docs-check"],
  });
}

function checkboxStates(html) {
  const states = new Map();
  const pattern = /<input\b[^>]*name="selected"[^>]*>/g;
  for (const match of html.matchAll(pattern)) {
    const tag = match[0];
    const valueMatch = tag.match(/value="(\d+)"/);
    assert.ok(valueMatch, `Expected numeric value in checkbox tag: ${tag}`);
    states.set(Number(valueMatch[1]), /\bchecked\b/.test(tag));
  }
  return states;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function collisionEntryHtml(html, ref) {
  const needle = `(${ref.kind}: ${ref.id})`;
  const match = html.match(
    new RegExp(
      `<li><strong>[\\s\\S]*?<small> ${escapeRegExp(needle)}</small><dl>[\\s\\S]*?</dl></li>`,
    ),
  );
  assert.ok(match, `Expected collision entry for ${needle}`);
  return match[0];
}

function assertCollisionEntryState(
  html,
  ref,
  { initiallyChecked, currentlySelected },
) {
  const entry = collisionEntryHtml(html, ref);
  const expectedOriginal = initiallyChecked
    ? "Checked (used in this session)"
    : "Unchecked (unused in this session)";
  const expectedCurrent = currentlySelected ? "Selected" : "Not selected";
  assert.match(
    entry,
    new RegExp(
      `<dt>Original session check</dt><dd>${escapeRegExp(expectedOriginal)}</dd>`,
    ),
  );
  assert.match(
    entry,
    new RegExp(
      `<dt>Current selection</dt><dd>${escapeRegExp(expectedCurrent)}</dd>`,
    ),
  );
}

test("summary and revision details agree before edits, after exchanges, and after restoring selections", () => {
  const question = buildFixtureQuestion();
  const snapshot = structuredClone(question);

  // Stage 1: before edits (initial used-item checks).
  const initialCollisions = findSaveReviewPinCollisions(question);
  assert.equal(initialCollisions.length, 1);
  assert.equal(initialCollisions[0].label, "docs-check");
  assert.deepEqual(
    initialCollisions[0].entries.map((entry) => ({
      ref: entry.ref,
      repo: entry.repo,
      folder: entry.folder,
      commit: entry.commit,
      initiallyChecked: entry.initiallyChecked,
      currentlySelected: entry.currentlySelected,
    })),
    [
      {
        ref: SKILL_USED_REF,
        repo: "github.com/example/skills",
        folder: "skills/team-a/docs-check",
        commit: COMMIT_A,
        initiallyChecked: true,
        currentlySelected: true,
      },
      {
        ref: SKILL_UNUSED_REF,
        repo: "github.com/example/skills",
        folder: "skills/team-b/docs-check",
        commit: COMMIT_B,
        initiallyChecked: false,
        currentlySelected: false,
      },
    ],
  );

  const initialSummary = summarizeSaveSelection(question);
  assert.equal(initialSummary.suggestedName, "docs-check-2");
  assert.equal(initialSummary.selectionState, "partial");
  assert.equal(initialSummary.totalCount, 4);
  assert.equal(initialSummary.selectedCount, 2);
  assert.equal(initialSummary.initialCheckedCount, 2);
  assert.equal(initialSummary.skillCount, 1);
  assert.equal(initialSummary.toolCount, 1);
  assert.equal(initialSummary.serverCount, 1);
  assert.deepEqual(initialSummary.serverGroups, [
    { server: "alpha-tools", toolCount: 1, tools: ["check_links"] },
  ]);
  assert.deepEqual(initialSummary.leftOut, []);
  assert.deepEqual(initialSummary.included, []);
  assert.equal(initialSummary.hasChanges, false);

  const initialViewHtml = renderPage(saveReviewPinCollisionsView(question));
  assert.deepEqual(
    [...checkboxStates(initialViewHtml).entries()],
    [
      [0, true],
      [1, false],
      [2, true],
      [3, false],
    ],
  );
  assertCollisionEntryState(initialViewHtml, SKILL_USED_REF, {
    initiallyChecked: true,
    currentlySelected: true,
  });
  assertCollisionEntryState(initialViewHtml, SKILL_UNUSED_REF, {
    initiallyChecked: false,
    currentlySelected: false,
  });
  assert.ok(
    collisionEntryHtml(initialViewHtml, SKILL_USED_REF).includes(COMMIT_A),
  );
  assert.ok(
    collisionEntryHtml(initialViewHtml, SKILL_USED_REF).includes(
      "skills/team-a/docs-check",
    ),
  );
  assert.ok(
    collisionEntryHtml(initialViewHtml, SKILL_UNUSED_REF).includes(COMMIT_B),
  );
  assert.ok(
    collisionEntryHtml(initialViewHtml, SKILL_UNUSED_REF).includes(
      "skills/team-b/docs-check",
    ),
  );

  const initialSummaryHtml = renderNodes([
    saveSelectionReviewSummary(question),
  ]);
  assert.match(
    initialSummaryHtml,
    /Suggested name: <code>docs-check-2<\/code>/,
  );
  assert.match(initialSummaryHtml, /2 of 4 items selected\./);
  assert.match(initialSummaryHtml, /1 skill and 1 tool across 1 server\./);
  assert.match(initialSummaryHtml, /alpha-tools: 1 tool \(check_links\)/);
  assert.match(
    initialSummaryHtml,
    /No changes from the initial used-item checks\./,
  );
  assert.doesNotMatch(initialSummaryHtml, /<(form|input|button|select)\b/i);

  // Stage 2: exchange only the two same-labelled skill candidates (count stays 2 of 4).
  const swappedSkills = [SKILL_UNUSED_REF, TOOL_ALPHA_USED_REF];
  const swappedSkillCollisions = findSaveReviewPinCollisions(
    question,
    swappedSkills,
  );
  assert.equal(swappedSkillCollisions.length, 1);
  assert.deepEqual(
    swappedSkillCollisions[0].entries.map((entry) => ({
      ref: entry.ref,
      folder: entry.folder,
      commit: entry.commit,
      initiallyChecked: entry.initiallyChecked,
      currentlySelected: entry.currentlySelected,
    })),
    [
      {
        ref: SKILL_USED_REF,
        folder: "skills/team-a/docs-check",
        commit: COMMIT_A,
        initiallyChecked: true,
        currentlySelected: false,
      },
      {
        ref: SKILL_UNUSED_REF,
        folder: "skills/team-b/docs-check",
        commit: COMMIT_B,
        initiallyChecked: false,
        currentlySelected: true,
      },
    ],
  );

  const swappedSkillSummary = summarizeSaveSelection(question, swappedSkills);
  assert.equal(swappedSkillSummary.selectedCount, 2);
  assert.equal(swappedSkillSummary.skillCount, 1);
  assert.equal(swappedSkillSummary.toolCount, 1);
  assert.equal(swappedSkillSummary.serverCount, 1);
  assert.deepEqual(swappedSkillSummary.serverGroups, [
    { server: "alpha-tools", toolCount: 1, tools: ["check_links"] },
  ]);
  assert.equal(swappedSkillSummary.hasChanges, true);
  assert.deepEqual(swappedSkillSummary.leftOut, [
    {
      ref: SKILL_USED_REF,
      label: "docs-check — github.com/example/skills/skills/team-a/docs-check",
    },
  ]);
  assert.deepEqual(swappedSkillSummary.included, [
    {
      ref: SKILL_UNUSED_REF,
      label: "docs-check — github.com/example/skills/skills/team-b/docs-check",
    },
  ]);

  const swappedSkillViewHtml = renderPage(
    saveReviewPinCollisionsView(question, { selected: swappedSkills }),
  );
  assert.deepEqual(
    [...checkboxStates(swappedSkillViewHtml).entries()],
    [
      [0, false],
      [1, true],
      [2, true],
      [3, false],
    ],
  );
  assertCollisionEntryState(swappedSkillViewHtml, SKILL_USED_REF, {
    initiallyChecked: true,
    currentlySelected: false,
  });
  assertCollisionEntryState(swappedSkillViewHtml, SKILL_UNUSED_REF, {
    initiallyChecked: false,
    currentlySelected: true,
  });

  const swappedSkillSummaryHtml = renderNodes([
    saveSelectionReviewSummary(question, swappedSkills),
  ]);
  assert.match(swappedSkillSummaryHtml, /2 of 4 items selected\./);
  assert.match(swappedSkillSummaryHtml, /1 skill and 1 tool across 1 server\./);
  assert.match(swappedSkillSummaryHtml, /alpha-tools: 1 tool \(check_links\)/);
  assert.match(swappedSkillSummaryHtml, /Used items left out \(1\)/);
  assert.match(
    swappedSkillSummaryHtml,
    /docs-check — github\.com\/example\/skills\/skills\/team-a\/docs-check<small> \(skill: skill:team-a\/docs-check\)<\/small>/,
  );
  assert.match(swappedSkillSummaryHtml, /Unused items included \(1\)/);
  assert.match(
    swappedSkillSummaryHtml,
    /docs-check — github\.com\/example\/skills\/skills\/team-b\/docs-check<small> \(skill: skill:team-b\/docs-check\)<\/small>/,
  );

  // Stage 3: exchange both the skill pair and the similarly named tools across distinct servers.
  const swappedBoth = [SKILL_UNUSED_REF, TOOL_BETA_UNUSED_REF];
  const swappedBothSummary = summarizeSaveSelection(question, swappedBoth);
  assert.equal(swappedBothSummary.selectedCount, 2);
  assert.equal(swappedBothSummary.skillCount, 1);
  assert.equal(swappedBothSummary.toolCount, 1);
  assert.equal(swappedBothSummary.serverCount, 1);
  assert.deepEqual(swappedBothSummary.serverGroups, [
    { server: "beta-tools", toolCount: 1, tools: ["check_links"] },
  ]);
  assert.equal(swappedBothSummary.hasChanges, true);
  assert.deepEqual(swappedBothSummary.leftOut, [
    {
      ref: SKILL_USED_REF,
      label: "docs-check — github.com/example/skills/skills/team-a/docs-check",
    },
    { ref: TOOL_ALPHA_USED_REF, label: "alpha-tools/check_links" },
  ]);
  assert.deepEqual(swappedBothSummary.included, [
    {
      ref: SKILL_UNUSED_REF,
      label: "docs-check — github.com/example/skills/skills/team-b/docs-check",
    },
    { ref: TOOL_BETA_UNUSED_REF, label: "beta-tools/check_links" },
  ]);

  const swappedBothViewHtml = renderPage(
    saveReviewPinCollisionsView(question, { selected: swappedBoth }),
  );
  assert.deepEqual(
    [...checkboxStates(swappedBothViewHtml).entries()],
    [
      [0, false],
      [1, true],
      [2, false],
      [3, true],
    ],
  );
  assertCollisionEntryState(swappedBothViewHtml, SKILL_USED_REF, {
    initiallyChecked: true,
    currentlySelected: false,
  });
  assertCollisionEntryState(swappedBothViewHtml, SKILL_UNUSED_REF, {
    initiallyChecked: false,
    currentlySelected: true,
  });

  const swappedBothSummaryHtml = renderNodes([
    saveSelectionReviewSummary(question, swappedBoth),
  ]);
  assert.match(swappedBothSummaryHtml, /2 of 4 items selected\./);
  assert.match(swappedBothSummaryHtml, /beta-tools: 1 tool \(check_links\)/);
  assert.doesNotMatch(
    swappedBothSummaryHtml,
    /alpha-tools: 1 tool \(check_links\)/,
  );
  assert.match(swappedBothSummaryHtml, /Used items left out \(2\)/);
  assert.match(
    swappedBothSummaryHtml,
    /alpha-tools\/check_links<small> \(tool: tool:alpha-tools\/check_links\)<\/small>/,
  );
  assert.match(swappedBothSummaryHtml, /Unused items included \(2\)/);
  assert.match(
    swappedBothSummaryHtml,
    /beta-tools\/check_links<small> \(tool: tool:beta-tools\/check_links\)<\/small>/,
  );

  // Stage 4: restore initial selections and confirm full agreement with Stage 1.
  const restored = [SKILL_USED_REF, TOOL_ALPHA_USED_REF];
  const restoredCollisions = findSaveReviewPinCollisions(question, restored);
  const restoredSummary = summarizeSaveSelection(question, restored);
  assert.deepEqual(restoredCollisions, initialCollisions);
  assert.deepEqual(restoredSummary, initialSummary);

  const restoredViewHtml = renderPage(
    saveReviewPinCollisionsView(question, { selected: restored }),
  );
  assert.deepEqual(
    [...checkboxStates(restoredViewHtml).entries()],
    [
      [0, true],
      [1, false],
      [2, true],
      [3, false],
    ],
  );
  assertCollisionEntryState(restoredViewHtml, SKILL_USED_REF, {
    initiallyChecked: true,
    currentlySelected: true,
  });
  assertCollisionEntryState(restoredViewHtml, SKILL_UNUSED_REF, {
    initiallyChecked: false,
    currentlySelected: false,
  });

  const restoredSummaryHtml = renderNodes([
    saveSelectionReviewSummary(question, restored),
  ]);
  assert.equal(restoredSummaryHtml, initialSummaryHtml);
  assert.deepEqual(question, snapshot);
});

test("exchanging same-server tool revisions preserves counts while updating fingerprints and rendered state", () => {
  const toolV1Ref = { kind: "tool", id: "tool:alpha-tools/check_links@1" };
  const toolV2Ref = { kind: "tool", id: "tool:alpha-tools/check_links@2" };
  const question = buildSaveQuestion({
    candidates: [
      {
        ref: toolV1Ref,
        item: {
          kind: "tool",
          server: "alpha-tools",
          package: "npm:@example/alpha-tools@1.0.0",
          tools: [{ name: "check_links", fingerprint: FP_ALPHA_1 }],
        },
      },
      {
        ref: toolV2Ref,
        item: {
          kind: "tool",
          server: "alpha-tools",
          package: "npm:@example/alpha-tools@1.1.0",
          tools: [{ name: "check_links", fingerprint: FP_ALPHA_2 }],
        },
      },
      {
        ref: TOOL_BETA_UNUSED_REF,
        item: {
          kind: "tool",
          server: "beta-tools",
          package: "npm:@example/beta-tools@2.0.0",
          tools: [{ name: "check_links", fingerprint: FP_BETA_1 }],
        },
      },
    ],
    events: [
      { type: "load", item: toolV1Ref, cause: "user", time: TIME, round: 1 },
      { type: "use", item: toolV1Ref, time: TIME, round: 1 },
      {
        type: "load",
        item: toolV2Ref,
        cause: "automatic",
        time: TIME,
        round: 1,
      },
      {
        type: "load",
        item: TOOL_BETA_UNUSED_REF,
        cause: "automatic",
        time: TIME,
        round: 1,
      },
    ],
    job: "Link check",
    takenNames: [],
  });

  // Distinct server beta-tools/check_links is not merged into the alpha-tools collision group.
  const initialGroups = findSaveReviewPinCollisions(question);
  assert.equal(initialGroups.length, 1);
  assert.equal(initialGroups[0].label, "alpha-tools/check_links");
  assert.deepEqual(
    initialGroups[0].entries.map((entry) => ({
      ref: entry.ref,
      server: entry.server,
      tools: entry.tools,
      initiallyChecked: entry.initiallyChecked,
      currentlySelected: entry.currentlySelected,
    })),
    [
      {
        ref: toolV1Ref,
        server: "alpha-tools",
        tools: [{ name: "check_links", fingerprint: FP_ALPHA_1 }],
        initiallyChecked: true,
        currentlySelected: true,
      },
      {
        ref: toolV2Ref,
        server: "alpha-tools",
        tools: [{ name: "check_links", fingerprint: FP_ALPHA_2 }],
        initiallyChecked: false,
        currentlySelected: false,
      },
    ],
  );

  // Swap alpha-tools/check_links v1 -> v2 without changing selectedCount, toolCount, or serverCount.
  const swapped = [toolV2Ref];
  const swappedGroups = findSaveReviewPinCollisions(question, swapped);
  assert.deepEqual(
    swappedGroups[0].entries.map((entry) => ({
      ref: entry.ref,
      initiallyChecked: entry.initiallyChecked,
      currentlySelected: entry.currentlySelected,
    })),
    [
      { ref: toolV1Ref, initiallyChecked: true, currentlySelected: false },
      { ref: toolV2Ref, initiallyChecked: false, currentlySelected: true },
    ],
  );

  const swappedSummary = summarizeSaveSelection(question, swapped);
  assert.equal(swappedSummary.selectedCount, 1);
  assert.equal(swappedSummary.toolCount, 1);
  assert.equal(swappedSummary.serverCount, 1);
  assert.deepEqual(swappedSummary.serverGroups, [
    { server: "alpha-tools", toolCount: 1, tools: ["check_links"] },
  ]);
  assert.equal(swappedSummary.hasChanges, true);
  assert.deepEqual(swappedSummary.leftOut, [
    { ref: toolV1Ref, label: "alpha-tools/check_links" },
  ]);
  assert.deepEqual(swappedSummary.included, [
    { ref: toolV2Ref, label: "alpha-tools/check_links" },
  ]);

  const swappedHtml = renderPage(
    saveReviewPinCollisionsView(question, { selected: swapped }),
  );
  assert.deepEqual(
    [...checkboxStates(swappedHtml).entries()],
    [
      [0, false],
      [1, true],
      [2, false],
    ],
  );
  assertCollisionEntryState(swappedHtml, toolV1Ref, {
    initiallyChecked: true,
    currentlySelected: false,
  });
  assertCollisionEntryState(swappedHtml, toolV2Ref, {
    initiallyChecked: false,
    currentlySelected: true,
  });
  assert.ok(collisionEntryHtml(swappedHtml, toolV1Ref).includes(FP_ALPHA_1));
  assert.ok(collisionEntryHtml(swappedHtml, toolV2Ref).includes(FP_ALPHA_2));

  const swappedSummaryHtml = renderNodes([
    saveSelectionReviewSummary(question, swapped),
  ]);
  assert.match(swappedSummaryHtml, /1 of 3 items selected\./);
  assert.match(swappedSummaryHtml, /Used items left out \(1\)/);
  assert.match(
    swappedSummaryHtml,
    /alpha-tools\/check_links<small> \(tool: tool:alpha-tools\/check_links@1\)<\/small>/,
  );
  assert.match(swappedSummaryHtml, /Unused items included \(1\)/);
  assert.match(
    swappedSummaryHtml,
    /alpha-tools\/check_links<small> \(tool: tool:alpha-tools\/check_links@2\)<\/small>/,
  );
});

test("reviewing and declining exchanged namesake selections performs no write or automatic save", async () => {
  const question = buildFixtureQuestion();
  const snapshot = structuredClone(question);

  // Decode form indexes for the exchanged selection and inspect read-only sections.
  const values = {
    action: [SAVE_QUESTION_ACTION],
    choice: ["not-now"],
    name: ["docs-check-2"],
    selected: ["1", "3"],
  };
  const answer = saveQuestionAnswer(question, values);
  assert.deepEqual(answer, {
    choice: "not-now",
    name: "docs-check-2",
    selected: [SKILL_UNUSED_REF, TOOL_BETA_UNUSED_REF],
  });

  const collisionSection = saveReviewPinCollisionsSection(
    question,
    answer.selected,
  );
  assert.ok(collisionSection !== null);
  const sectionHtml = renderNodes([collisionSection]);
  assert.doesNotMatch(sectionHtml, /<(form|input|button|select)\b/i);

  const summaryHtml = renderNodes([
    saveSelectionReviewSummary(question, answer.selected),
  ]);
  assert.doesNotMatch(summaryHtml, /<(form|input|button|select)\b/i);

  let writes = 0;
  const neverPut = async () => {
    writes++;
    throw new Error("must not write when declining or opting out");
  };

  for (const choice of ["not-now", "never-in-project"]) {
    const submitted = await submitSaveQuestion(
      question,
      { ...values, choice: [choice] },
      neverPut,
    );
    assert.equal(
      submitted.result.status,
      choice === "not-now" ? "not-saved" : "opt-out",
    );
  }

  assert.equal(writes, 0);
  assert.deepEqual(question, snapshot);

  const viewHtml = renderPage(
    saveReviewPinCollisionsView(question, { selected: answer.selected }),
  );
  assert.match(viewHtml, /name="choice" value="save"/);
  assert.match(viewHtml, /name="choice" value="not-now"/);
  assert.match(viewHtml, /name="choice" value="never-in-project"/);
});
