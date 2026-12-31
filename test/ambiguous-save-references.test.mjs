import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import {
  answerSaveQuestion,
  buildSaveQuestion,
} from "../packages/core/src/save-question.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const FP_A = `sha256:${"1".repeat(64)}`;
const FP_B = `sha256:${"2".repeat(64)}`;
const skill = (path, commit = COMMIT_A) => ({
  kind: "skill",
  name: "site-check",
  repo: "github.com/example/skills",
  path,
  commit,
});
const tool = (name, fingerprint, server = "site-tools") => ({
  kind: "tool",
  server,
  package: "npm:@example/site-tools@1.2.3",
  tools: [{ name, fingerprint }],
});

function question(candidates) {
  return buildSaveQuestion({ candidates, events: [], takenNames: [] });
}

function selection(selected) {
  return { choice: "save", name: "ambiguous-check", selected };
}

async function save(q, selected) {
  let text;
  let calls = 0;
  const result = await answerSaveQuestion(
    q,
    selection(selected),
    async (value) => {
      calls++;
      text = value;
      const belt = readBelt(value, "local");
      assert.equal(belt.ok, true);
      return { status: "stored", entry: { id: "saved" } };
    },
  );
  return { result, calls, text };
}

test("rejects a selected reference backed by different paths in either row order", async () => {
  const first = { kind: "skill", id: "same-ref" };
  for (const candidates of [
    [
      { ref: first, item: skill("skills/one") },
      { ref: first, item: skill("skills/two") },
    ],
    [
      { ref: first, item: skill("skills/two") },
      { ref: first, item: skill("skills/one") },
    ],
  ]) {
    const { result, calls } = await save(question(candidates), [first]);
    assert.equal(result.status, "invalid");
    assert.match(result.problems.join(" "), /conflicting candidates.*Refresh/i);
    assert.equal(calls, 0);
  }
});

test("rejects different commits behind a selected reference", async () => {
  const ref = { kind: "skill", id: "same-ref" };
  const q = question([
    { ref, item: skill("skills/site-check", COMMIT_A) },
    { ref, item: skill("skills/site-check", COMMIT_B) },
  ]);
  const { result, calls } = await save(q, [ref]);
  assert.equal(result.status, "invalid");
  assert.equal(calls, 0);
});

test("an unselected ambiguous reference does not block a valid selection", async () => {
  const duplicate = { kind: "skill", id: "ambiguous" };
  const valid = { kind: "skill", id: "valid" };
  const { result, calls } = await save(
    question([
      { ref: duplicate, item: skill("skills/one") },
      { ref: duplicate, item: skill("skills/two") },
      { ref: valid, item: skill("skills/valid") },
    ]),
    [valid],
  );
  assert.equal(result.status, "saved");
  assert.equal(calls, 1);
});

test("repeated selections of one unambiguous row are saved once", async () => {
  const ref = { kind: "skill", id: "one" };
  const { result, calls, text } = await save(
    question([{ ref, item: skill("skills/site-check") }]),
    [ref, ref],
  );
  assert.equal(result.status, "saved");
  assert.equal(calls, 1);
  assert.equal(JSON.parse(text).items.length, 1);
});

test("a skill and tool may share an id and compatible tool rows keep server grouping", async () => {
  const skillRef = { kind: "skill", id: "shared" };
  const toolRef = { kind: "tool", id: "shared" };
  const { result, calls, text } = await save(
    question([
      { ref: skillRef, item: skill("skills/site-check") },
      { ref: toolRef, item: tool("check_links", FP_A) },
      { ref: toolRef, item: tool("read_meta", FP_B) },
    ]),
    [skillRef, toolRef],
  );
  assert.equal(result.status, "saved");
  assert.equal(calls, 1);
  const belt = JSON.parse(text);
  assert.equal(belt.items.length, 2);
  assert.equal(belt.items[1].tools.length, 2);
});
