import assert from "node:assert/strict";
import { mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { previewSaveRebaseFileDifference } from "../packages/picker/src/save-rebase-file-difference.ts";
import { rebaseSaveReviewSelection } from "../packages/picker/src/save-review-selection-rebase.ts";

const TIME = "2026-12-30T10:00:00.000Z";
const SERVER_URL = "https://example.com/tools";

function skill(id, name, revision, checkedPath = `skills/${name}`) {
  return {
    ref: { kind: "skill", id },
    item: {
      kind: "skill",
      name,
      repo: "github.com/example/skills",
      path: checkedPath,
      commit: revision.repeat(40),
    },
  };
}

function tool(id, name, fingerprint) {
  return {
    ref: { kind: "tool", id },
    item: {
      kind: "tool",
      server: "shared-server",
      url: SERVER_URL,
      tools: [{ name, fingerprint: `sha256:${fingerprint.repeat(64)}` }],
    },
  };
}

function question(candidates, used, job = "save review") {
  return buildSaveQuestion({
    candidates,
    events: used.map((item) => ({
      type: "use",
      item: item.ref,
      time: TIME,
      round: 1,
    })),
    job,
    takenNames: [],
  });
}

async function compare(oldQuestion, selected, nextQuestion, name) {
  const draft = { name, selected };
  const rebase = rebaseSaveReviewSelection(oldQuestion, draft, nextQuestion);
  return {
    draft,
    rebase,
    result: await previewSaveRebaseFileDifference(oldQuestion, draft, rebase),
  };
}

test("version changes in checked members appear in both validated file previews", async () => {
  const old = skill("skill:used", "used", "a");
  const next = skill("skill:used", "used", "b");
  const stable = skill("skill:stable", "stable", "c");
  const oldQuestion = question([old, stable], [old, stable]);
  const nextQuestion = question([next, stable], [next, stable]);
  const { result } = await compare(
    oldQuestion,
    [old.ref, stable.ref],
    nextQuestion,
    "saved-review",
  );

  assert.equal(result.original.status, "ready");
  assert.equal(result.refreshed.status, "ready");
  assert.equal(result.fileChanged, true);
  assert.equal(result.checkedMembersChanged, true);
  assert.deepEqual(result.uncheckedCandidateChanges, []);
  assert.equal(readBelt(result.original.text, "local").ok, true);
  assert.equal(readBelt(result.refreshed.text, "local").ok, true);
  assert.match(result.original.text, new RegExp("a{40}"));
  assert.match(result.refreshed.text, new RegExp("c{40}"));
  assert.doesNotMatch(result.refreshed.text, new RegExp("b{40}"));
});

test("an unchecked disappearance is called out without changing the proposed file", async () => {
  const used = skill("skill:used", "used", "a");
  const unused = skill("skill:unused", "unused", "b");
  const oldQuestion = question([used, unused], [used]);
  const nextQuestion = question([used], [used]);
  const { result } = await compare(
    oldQuestion,
    [used.ref],
    nextQuestion,
    "saved-review",
  );

  assert.equal(result.fileChanged, false);
  assert.equal(result.checkedMembersChanged, false);
  assert.deepEqual(result.uncheckedCandidateChanges, [unused.ref]);
});

test("tools sharing one server stay together in the exact refreshed preview", async () => {
  const first = tool("tool:read", "read_doc", "1");
  const second = tool("tool:search", "search_doc", "2");
  const oldQuestion = question([first, second], [first]);
  const nextQuestion = question([first, second], [first, second]);
  const { result } = await compare(
    oldQuestion,
    [first.ref],
    nextQuestion,
    "saved-review",
  );

  assert.equal(result.fileChanged, true);
  assert.equal(result.checkedMembersChanged, true);
  const parsed = readBelt(result.refreshed.text, "local");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.belt.items.length, 1);
  assert.deepEqual(
    parsed.belt.items[0].tools.map((entry) => entry.name),
    ["read_doc", "search_doc"],
  );
  assert.deepEqual(result.newDefaultsFromFirstUse, [second.ref]);
});

test("invalid proposed names stay visible as invalid in both previews", async () => {
  const used = skill("skill:used", "used", "a");
  const oldQuestion = question([used], [used]);
  const nextQuestion = question([used], [used]);
  const { result } = await compare(
    oldQuestion,
    [used.ref],
    nextQuestion,
    "not a valid name",
  );

  assert.equal(result.original.status, "invalid");
  assert.equal(result.refreshed.status, "invalid");
  assert.equal(result.original.problems[0].target, "name");
  assert.equal(result.fileChanged, false);
  assert.equal(result.checkedMembersChanged, null);
});

test("previewing rebase files writes nothing to the filesystem", async () => {
  const raw = await mkdtemp(join(tmpdir(), "ct-save-rebase-preview-"));
  const root = await realpath(raw);
  try {
    const used = skill("skill:used", "used", "a");
    const refreshed = skill("skill:used", "used", "b");
    const oldQuestion = question([used], [used]);
    const nextQuestion = question([refreshed], [refreshed]);
    await compare(oldQuestion, [used.ref], nextQuestion, "saved-review");
    assert.deepEqual(await readdir(root), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
