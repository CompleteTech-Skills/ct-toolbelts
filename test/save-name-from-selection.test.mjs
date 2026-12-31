import assert from "node:assert/strict";
import test from "node:test";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import {
  previewSaveNameFromSelection,
  resolveSaveNamePreview,
} from "../packages/picker/src/save-name-suggestion.ts";
import {
  SAVE_QUESTION_ACTION,
  submitSaveQuestion,
} from "../packages/picker/src/save-belt-screen.ts";

const time = "2026-12-30T10:00:00.000Z";
const skill = (name, path, commit) => ({
  kind: "skill",
  name,
  repo: "github.com/example/skills",
  path,
  commit,
});
const tool = (server, name, fingerprint) => ({
  kind: "tool",
  server,
  package: `npm:@example/${server}@1.0.0`,
  tools: [{ name, fingerprint: `sha256:${fingerprint.repeat(64)}` }],
});

function question() {
  return buildSaveQuestion({
    candidates: [
      {
        ref: { kind: "skill", id: "used" },
        item: skill("used-skill", "skills/used", "a".repeat(40)),
      },
      {
        ref: { kind: "skill", id: "unused" },
        item: skill("unused-skill", "skills/unused", "b".repeat(40)),
      },
      {
        ref: { kind: "tool", id: "docs/read" },
        item: tool("docs", "read_docs", "1"),
      },
      {
        ref: { kind: "tool", id: "docs/search" },
        item: tool("docs", "search_docs", "2"),
      },
    ],
    events: [
      {
        type: "use",
        item: { kind: "skill", id: "used" },
        time,
        round: 1,
      },
    ],
    job: "original job",
    takenNames: [],
  });
}

test("previews selected unchecked items in original question order", () => {
  const q = question();
  assert.equal(q.suggestedName, "original-job");
  assert.equal(q.items[1].checked, false);
  assert.equal(q.items[2].checked, false);
  assert.equal(q.items[3].checked, false);

  const preview = previewSaveNameFromSelection(
    q,
    "my-carefully-edited-name",
    [
      { kind: "tool", id: "docs/search" },
      { kind: "skill", id: "unused" },
      { kind: "tool", id: "docs/read" },
    ],
    [],
  );

  assert.deepEqual(preview, {
    status: "preview",
    currentName: "my-carefully-edited-name",
    suggestedName: "unused-skill-docs-read-docs-docs-search",
  });
  assert.equal(
    resolveSaveNamePreview(preview, "keep-name"),
    "my-carefully-edited-name",
  );
  assert.equal(
    resolveSaveNamePreview(preview, "use-suggestion"),
    preview.suggestedName,
  );
  assert.equal(q.items[1].checked, false);
});

test("empty or unknown selection has no invented replacement", () => {
  const q = question();
  const empty = previewSaveNameFromSelection(q, "typed-name", [], []);
  assert.deepEqual(empty, { status: "empty-selection" });
  assert.equal(resolveSaveNamePreview(empty, "use-suggestion"), null);
  assert.deepEqual(
    previewSaveNameFromSelection(
      q,
      "typed-name",
      [{ kind: "skill", id: "missing" }],
      [],
    ),
    { status: "empty-selection" },
  );
});

test("long labels are capped and taken names are avoided", () => {
  const q = buildSaveQuestion({
    candidates: [
      {
        ref: { kind: "skill", id: "long" },
        item: skill("a".repeat(70), "skills/long", "c".repeat(40)),
      },
    ],
    events: [],
    job: "initial",
    takenNames: [],
  });
  const preview = previewSaveNameFromSelection(
    q,
    "keep-this",
    [{ kind: "skill", id: "long" }],
    ["a".repeat(40)],
  );

  assert.equal(preview.status, "preview");
  assert.equal(preview.suggestedName.length, 40);
  assert.equal(preview.suggestedName, `${"a".repeat(38)}-2`);
});

test("preview and cancellation do not write; eventual explicit save handles a collision", async () => {
  const q = question();
  const selected = [{ kind: "skill", id: "unused" }];
  const preview = previewSaveNameFromSelection(q, "typed-name", selected, [
    "unused-skill",
  ]);
  assert.equal(preview.status, "preview");
  assert.equal(preview.suggestedName, "unused-skill-2");

  let writes = 0;
  const put = async () => {
    writes++;
    return { status: "exists" };
  };
  assert.equal(resolveSaveNamePreview(preview, "keep-name"), "typed-name");
  assert.equal(writes, 0);

  const result = await submitSaveQuestion(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: [resolveSaveNamePreview(preview, "use-suggestion")],
      selected: ["1"],
    },
    put,
  );
  assert.equal(result.result.status, "name-taken");
  assert.equal(writes, 1);
});
