import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import {
  INVALID_SELECTION_MESSAGE,
  SAVE_QUESTION_ACTION,
  submitSaveQuestion,
} from "../packages/picker/src/save-belt-screen.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const time = "2026-12-30T10:00:00.000Z";
const candidates = [
  {
    ref: { kind: "skill", id: "skill:one" },
    item: {
      kind: "skill",
      name: "one",
      repo: "github.com/example/skills",
      path: "skills/one",
      commit: "a".repeat(40),
    },
  },
  {
    ref: { kind: "tool", id: "tool:two" },
    item: {
      kind: "tool",
      server: "docs-tools",
      package: "npm:@example/docs-tools@1.0.0",
      tools: [{ name: "search_docs", fingerprint: `sha256:${"1".repeat(64)}` }],
    },
  },
  {
    ref: { kind: "skill", id: "skill:three" },
    item: {
      kind: "skill",
      name: "three",
      repo: "github.com/example/skills",
      path: "skills/three",
      commit: "b".repeat(40),
    },
  },
];

function question() {
  return buildSaveQuestion({
    candidates,
    events: [],
    job: "Docs search",
    takenNames: [],
  });
}

function values(selected) {
  return {
    action: [SAVE_QUESTION_ACTION],
    choice: ["save"],
    name: ["edited-belt"],
    selected,
  };
}

for (const [description, selected, visible] of [
  ["middle", ["0", "obsolete", "2"], ["0", "2"]],
  ["end", ["0", "2", "99"], ["0", "2"]],
  ["noncanonical", ["0", "02", "2"], ["0", "2"]],
  ["empty", [], []],
]) {
  test(`rejects a ${description} invalid selection without saving a smaller belt`, async () => {
    const q = question();
    let writes = 0;
    const submitted = await submitSaveQuestion(
      q,
      values(selected),
      async () => {
        writes++;
        throw new Error("invalid selection must not write");
      },
    );

    assert.equal(submitted.result.status, "invalid");
    assert.equal(writes, 0);
    if (description === "empty") {
      assert.deepEqual(submitted.result.problems, [
        "Select at least one item to save.",
      ]);
    } else {
      assert.ok(submitted.result.problems.includes(INVALID_SELECTION_MESSAGE));
    }
    const html = renderPage(submitted.view);
    assert.match(html, /name="name" value="edited-belt"/);
    for (const index of visible) {
      assert.match(
        html,
        new RegExp(`name="selected" value="${index}" checked`),
      );
    }
    for (const index of ["0", "1", "2"].filter(
      (index) => !visible.includes(index),
    )) {
      assert.doesNotMatch(
        html,
        new RegExp(`name="selected" value="${index}" checked`),
      );
    }
    assert.match(
      html,
      description === "empty"
        ? /Select at least one item to save\./
        : /invalid or unavailable/,
    );
  });
}

test("a corrected retry saves exactly the selected skill and tool references", async () => {
  const q = question();
  let writes = 0;
  let savedText = "";
  const submitted = await submitSaveQuestion(
    q,
    values(["0", "1"]),
    async (text, origin) => {
      writes++;
      assert.equal(origin, "saved");
      savedText = text;
      const parsed = readBelt(text, "local");
      assert.equal(parsed.ok, true);
      return {
        status: "stored",
        entry: {
          id: "c".repeat(64),
          origin,
          storedAt: time,
          name: parsed.belt.name,
          version: parsed.belt.version,
          text,
        },
      };
    },
  );

  assert.equal(submitted.result.status, "saved");
  assert.equal(writes, 1);
  const parsed = readBelt(savedText, "local");
  assert.equal(parsed.ok, true);
  assert.deepEqual(
    parsed.belt.items.map((item) =>
      item.kind === "skill" ? item.path : item.tools[0].name,
    ),
    ["skills/one", "search_docs"],
  );
});

test("Not now and project opt-out keep their behavior with an empty selection", async () => {
  const q = question();
  let writes = 0;
  const put = async () => {
    writes++;
    throw new Error("non-save choices must not write");
  };
  const notNow = await submitSaveQuestion(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["not-now"],
      name: [""],
      selected: [],
    },
    put,
  );
  const optOut = await submitSaveQuestion(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["never-in-project"],
      name: [""],
      selected: [],
    },
    put,
  );
  assert.equal(notNow.result.status, "not-saved");
  assert.equal(optOut.result.status, "opt-out");
  assert.equal(writes, 0);
});
