import assert from "node:assert/strict";
import test from "node:test";
import { saveQuestionPinAbbreviation } from "../packages/picker/src/save-question-pin-abbreviation.ts";

function question(items) {
  return {
    suggestedName: "sample",
    choices: ["save", "not-now", "never-in-project"],
    items: items.map(({ id, item, checked = false }) => ({
      ref: { kind: "skill", id },
      item: { kind: "skill", ...item },
      label: item.name,
      checked,
    })),
  };
}

test("uses the complete question for stable long-prefix labels and keeps full detail", () => {
  const common = "123456789abcdef";
  const q = question([
    {
      id: "a",
      item: {
        name: "lint",
        repo: "github.com/one/skills",
        path: "skills/lint",
        commit: `${common}0${"a".repeat(24)}`,
        checked: true,
      },
      checked: true,
    },
    {
      id: "b",
      item: {
        name: "lint",
        repo: "github.com/two/skills",
        path: "skills/lint",
        commit: `${common}1${"b".repeat(24)}`,
      },
    },
  ]);
  const labels = saveQuestionPinAbbreviation(q);
  assert.equal(labels[0].label, `lint · ${common}0`);
  assert.equal(labels[1].label, `lint · ${common}1`);
  assert.equal(
    labels[0].detail,
    `${q.items[0].item.repo}/${q.items[0].item.path} · commit ${q.items[0].item.commit}`,
  );
  assert.strictEqual(labels[0].ref, q.items[0].ref);
});

test("supports 40 and 64 character commits and identical names across repositories", () => {
  const labels = saveQuestionPinAbbreviation(
    question([
      {
        id: "short-a",
        item: {
          name: "format",
          repo: "github.com/one/tools",
          path: "format",
          commit: `${"a".repeat(39)}1`,
        },
      },
      {
        id: "short-b",
        item: {
          name: "format",
          repo: "github.com/two/tools",
          path: "format",
          commit: `${"a".repeat(39)}2`,
        },
      },
      {
        id: "long-a",
        item: {
          name: "format",
          repo: "github.com/three/tools",
          path: "format",
          commit: `${"c".repeat(63)}1`,
        },
      },
      {
        id: "long-b",
        item: {
          name: "format",
          repo: "github.com/four/tools",
          path: "format",
          commit: `${"c".repeat(63)}2`,
        },
      },
    ]),
  );
  assert.equal(labels[0].label, `format · ${"a".repeat(39)}1`);
  assert.equal(labels[1].label, `format · ${"a".repeat(39)}2`);
  assert.equal(labels[2].label, `format · ${"c".repeat(63)}1`);
  assert.equal(labels[3].label, `format · ${"c".repeat(63)}2`);
});

test("uses location for the same commit and is independent of checkbox changes", () => {
  const commit = "d".repeat(40);
  const q = question([
    {
      id: "first",
      item: {
        name: "review",
        repo: "github.com/acme/a",
        path: "skills/review",
        commit,
      },
      checked: true,
    },
    {
      id: "second",
      item: {
        name: "review",
        repo: "github.com/acme/b",
        path: "skills/review",
        commit,
      },
    },
  ]);
  const before = saveQuestionPinAbbreviation(q);
  q.items[0].checked = false;
  q.items[1].checked = true;
  const after = saveQuestionPinAbbreviation(q);
  assert.deepEqual(after, before);
  assert.equal(before[0].label, "review · github.com/acme/a/skills/review");
  assert.equal(before[1].label, "review · github.com/acme/b/skills/review");
  assert.strictEqual(before[0].ref, q.items[0].ref);
  assert.strictEqual(before[1].ref, q.items[1].ref);
});
