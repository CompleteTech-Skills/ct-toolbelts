import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import {
  renderSaveQuestionProvenanceReview,
  summarizeSaveQuestionProvenance,
} from "../packages/picker/src/save-question-provenance-review.ts";

const selectedA = {
  kind: "skill",
  name: "same-name",
  repo: "github.com/example/alpha",
  path: "skills/alpha",
  commit: "a".repeat(40),
  found_on: ["skills.sh", "skillsmp"],
};
const selectedB = {
  kind: "skill",
  name: "same-name",
  repo: "github.com/example/beta",
  path: "packages/beta",
  commit: "b".repeat(40),
  found_on: ["agentskill.sh"],
};
const uncheckedSkill = {
  kind: "skill",
  name: "unchecked",
  repo: "github.com/example/hidden",
  path: "skill",
  commit: "c".repeat(40),
  found_on: ["skillsmp"],
};
const tool = {
  kind: "tool",
  server: "docs-server",
  package: "npm:@example/docs-server@1.2.3",
  tools: [{ name: "search_docs", fingerprint: `sha256:${"1".repeat(64)}` }],
};

function question() {
  return buildSaveQuestion({
    candidates: [
      { ref: { kind: "skill", id: "alpha" }, item: selectedA },
      { ref: { kind: "skill", id: "beta" }, item: selectedB },
      { ref: { kind: "skill", id: "unchecked" }, item: uncheckedSkill },
      { ref: { kind: "tool", id: "docs" }, item: tool },
    ],
    events: [
      {
        type: "use",
        item: { kind: "skill", id: "alpha" },
        time: "2026-12-30T10:00:00Z",
        round: 1,
      },
    ],
    job: "docs",
    takenNames: [],
  });
}

test("provenance review groups selected skill sites and keeps same-name identities separate", () => {
  const q = question();
  const summary = summarizeSaveQuestionProvenance(q);
  assert.equal(summary.skills.length, 1);
  assert.deepEqual(summary.skills[0], {
    name: "same-name",
    repo: "github.com/example/alpha",
    folder: "skills/alpha",
    foundOn: ["skills.sh", "skillsmp"],
    discoveryKnown: true,
  });
  const both = summarizeSaveQuestionProvenance(q, [
    { kind: "skill", id: "alpha" },
    { kind: "skill", id: "beta" },
  ]);
  assert.deepEqual(
    both.skills.map((skill) => [skill.repo, skill.folder, skill.foundOn]),
    [
      ["github.com/example/alpha", "skills/alpha", ["skills.sh", "skillsmp"]],
      ["github.com/example/beta", "packages/beta", ["agentskill.sh"]],
    ],
  );
  assert.doesNotMatch(JSON.stringify(both), /unchecked/);
  const html = renderSaveQuestionProvenanceReview(q, [
    { kind: "skill", id: "alpha" },
    { kind: "skill", id: "beta" },
  ])
    .children.map((node) => JSON.stringify(node))
    .join(" ");
  assert.match(html, /Found on: skills\.sh, skillsmp/);
  assert.match(html, /Found on: agentskill\.sh/);
  assert.match(html, /Discovery labels do not imply trust/);
});

test("manual selection replaces checked defaults, missing sites are explicit, and tools-only works", () => {
  const q = question();
  q.items[1].item.found_on = undefined;
  const edited = summarizeSaveQuestionProvenance(q, [
    { kind: "skill", id: "beta" },
    { kind: "tool", id: "docs" },
  ]);
  assert.equal(edited.skills.length, 1);
  assert.equal(edited.skills[0].repo, "github.com/example/beta");
  assert.equal(edited.skills[0].folder, "packages/beta");
  assert.deepEqual(edited.skills[0].foundOn, []);
  assert.equal(edited.skills[0].discoveryKnown, false);
  assert.equal(edited.toolCount, 1);
  assert.equal(
    summarizeSaveQuestionProvenance(q, [{ kind: "tool", id: "docs" }]).skills
      .length,
    0,
  );
});

test("discovery metadata survives an actual disposable save and readBelt unchanged", async () => {
  const q = question();
  const selected = [{ kind: "skill", id: "alpha" }];
  const before = summarizeSaveQuestionProvenance(q, selected);
  let storedText;
  const result = await (
    await import("../packages/core/src/save-question.ts")
  ).answerSaveQuestion(
    q,
    { choice: "save", name: "provenance-check", selected },
    async (text) => {
      storedText = text;
      const parsed = readBelt(text, "local");
      assert.equal(parsed.ok, true);
      return {
        status: "stored",
        entry: {
          id: "disposable",
          text,
          origin: "saved",
          storedAt: "2026-12-30T10:00:00Z",
          name: parsed.belt.name,
          version: parsed.belt.version,
        },
      };
    },
  );
  assert.equal(result.status, "saved");
  const parsed = readBelt(storedText, "local");
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.belt.items[0].found_on, selectedA.found_on);
  assert.deepEqual(summarizeSaveQuestionProvenance(q, selected), before);
  assert.equal(before.trustImplied, false);
});
