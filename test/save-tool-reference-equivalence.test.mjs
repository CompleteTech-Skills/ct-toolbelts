import assert from "node:assert/strict";
import test from "node:test";
import { prepareIndividualSaveCandidates } from "../packages/core/src/individual-save-candidates.ts";
import {
  answerSaveQuestion,
  buildSaveQuestion,
} from "../packages/core/src/save-question.ts";

const legacy = { kind: "tool", id: "docs/read" };
const prefixed = { kind: "tool", id: "tool:docs/read" };
const sibling = { kind: "tool", id: "tool:docs/search" };
const other = { kind: "tool", id: "archive/read" };
const skill = { kind: "skill", id: "docs/read" };
const read = { name: "read", fingerprint: `sha256:${"a".repeat(64)}` };
const search = { name: "search", fingerprint: `sha256:${"b".repeat(64)}` };
const docs = {
  kind: "tool",
  server: "docs",
  package: "npm:@example/docs@1.0.0",
  tools: [search, read],
};
const metadata = [
  { ref: { kind: "tool", id: "docs" }, item: docs },
  { ref: other, item: { kind: "tool", server: "archive", tools: [read] } },
  {
    ref: skill,
    item: {
      kind: "skill",
      name: "review",
      repo: "github.com/example/skills",
      path: "review",
      commit: "c".repeat(40),
    },
  },
];
const event = { time: "2026-12-30T10:00:00.000Z", round: 1 };

for (const [first, alias] of [
  [legacy, prefixed],
  [prefixed, legacy],
]) {
  test(`use of ${alias.id} checks only ${first.id}`, () => {
    const eligible = [sibling, first, other, skill];
    const { candidates } = prepareIndividualSaveCandidates(eligible, metadata);
    const question = buildSaveQuestion({
      candidates,
      events: [
        ...eligible.map((item) => ({
          ...event,
          type: "load",
          item,
          cause: "user",
        })),
        { ...event, type: "use", item: alias },
      ],
      takenNames: [],
    });
    assert.deepEqual(
      question.items.map(({ ref, checked }) => [ref, checked]),
      [
        [sibling, false],
        [first, true],
        [other, false],
        [skill, false],
      ],
    );
  });

  test(`keeps ${first.id} in the form and saves only the selected tool once`, async () => {
    const prepared = prepareIndividualSaveCandidates(
      [sibling, first, other, alias, skill],
      metadata,
    );
    assert.deepEqual(prepared.missing, []);
    assert.deepEqual(prepared.ambiguous, []);
    assert.deepEqual(
      prepared.candidates.map(({ ref }) => ref),
      [sibling, first, other, skill],
    );

    const question = buildSaveQuestion({
      candidates: prepared.candidates,
      events: [alias, sibling].map((item) => ({ ...event, type: "use", item })),
      takenNames: [],
    });
    assert.deepEqual(
      question.items.filter((row) => row.checked).map((row) => row.ref),
      [sibling, first],
    );
    const selected = question.items[1].ref;
    const writes = [];
    const put = async (text, origin) => {
      writes.push({ origin, items: JSON.parse(text).items });
      return { status: "stored", entry: { id: "example" } };
    };
    const answer = {
      choice: "save",
      name: "docs-reader",
      selected: [selected, selected],
    };
    assert.deepEqual(
      await answerSaveQuestion(question, { ...answer, choice: "not-now" }, put),
      { status: "not-saved" },
    );
    const unlisted = await answerSaveQuestion(
      question,
      { ...answer, selected: [alias] },
      put,
    );
    assert.equal(unlisted.status, "invalid");
    assert.equal(writes.length, 0);
    assert.deepEqual(await answerSaveQuestion(question, answer, put), {
      status: "saved",
      id: "example",
    });
    assert.deepEqual(writes, [
      { origin: "saved", items: [{ ...docs, tools: [read] }] },
    ]);
  });

  test(`reports ambiguous and missing tools once with ${first.id} first`, () => {
    const conflict = {
      ref: alias,
      item: { ...docs, tools: [{ ...read, fingerprint: search.fingerprint }] },
    };
    const missing = { kind: "tool", id: "docs/list" };
    const result = prepareIndividualSaveCandidates(
      [first, missing, sibling, alias, { kind: "tool", id: "tool:docs/list" }],
      [...metadata, conflict],
    );
    assert.deepEqual(result.ambiguous, [first]);
    assert.deepEqual(result.missing, [missing]);
    assert.deepEqual(
      result.candidates.map(({ ref }) => ref),
      [sibling],
    );
  });
}

test("unqualified tool references still require an exact match", () => {
  const ref = { kind: "tool", id: "read" };
  const question = buildSaveQuestion({
    candidates: [{ ref, item: { ...docs, tools: [read] } }],
    events: [
      { ...event, type: "use", item: { kind: "tool", id: "tool:read" } },
    ],
    takenNames: [],
  });
  assert.equal(question.items[0].checked, false);
});
