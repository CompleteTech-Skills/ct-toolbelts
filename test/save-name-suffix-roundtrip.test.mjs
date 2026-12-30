import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import {
  SAVE_QUESTION_ACTION,
  saveQuestionView,
  submitSaveQuestion,
} from "../packages/picker/src/save-belt-screen.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const time = "2026-12-30T12:00:00.000Z";
const firstItem = {
  kind: "skill",
  name: "selected-skill",
  repo: "github.com/example/skills",
  path: "skills/selected-skill",
  commit: "a".repeat(40),
};
const secondItem = {
  kind: "skill",
  name: "other-skill",
  repo: "github.com/example/skills",
  path: "skills/other-skill",
  commit: "b".repeat(40),
};
const candidates = [
  { ref: { kind: "skill", id: "skill:selected" }, item: firstItem },
  { ref: { kind: "skill", id: "skill:other" }, item: secondItem },
];

async function withLibrary(run) {
  const raw = await mkdtemp(join(tmpdir(), "ct-save-name-roundtrip-"));
  const root = await realpath(raw);
  try {
    const library = openBeltLibrary({
      root,
      read: (text) => readBelt(text, "local"),
      now: () => new Date(time),
    });
    await run(library, root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function beltText(name, item) {
  return JSON.stringify({
    format_version: 1,
    name,
    version: "1.0.0",
    items: [item],
  });
}

test("crowded suggested names survive the save screen and reopen unchanged", async () => {
  await withLibrary(async (library, root) => {
    // The hyphen at character 40 is trimmed before suffix space is reserved.
    const longJob = `${"a".repeat(39)} second phase`;
    const longBase = "a".repeat(39);
    const longTaken = [
      longBase.toUpperCase(),
      ...Array.from(
        { length: 8 },
        (_, index) => `${longBase.slice(0, 38)}-${index + 2}`,
      ),
    ];
    for (const [index, name] of longTaken.entries()) {
      const item = { ...firstItem, path: `skills/earlier-${index}` };
      assert.equal(
        (await library.put(beltText(name, item), "saved")).status,
        "stored",
      );
    }

    const fallbackTaken = [
      "MY-BELT",
      ...Array.from({ length: 8 }, (_, index) => `my-belt-${index + 2}`),
    ];
    for (const [index, name] of fallbackTaken.entries()) {
      const item = { ...secondItem, path: `skills/fallback-earlier-${index}` };
      assert.equal(
        (await library.put(beltText(name, item), "saved")).status,
        "stored",
      );
    }

    const scenarios = [
      { job: longJob, takenNames: longTaken, expected: `${"a".repeat(37)}-10` },
      { job: "!!! ___", takenNames: fallbackTaken, expected: "my-belt-10" },
    ];

    for (const [scenarioIndex, scenario] of scenarios.entries()) {
      const question = buildSaveQuestion({
        candidates,
        events: [
          { type: "use", item: candidates[0].ref, time, round: 1 },
          { type: "use", item: candidates[1].ref, time, round: 1 },
        ],
        job: scenario.job,
        takenNames: scenario.takenNames,
      });
      assert.equal(question.suggestedName, scenario.expected);
      const html = renderPage(saveQuestionView(question));
      assert.match(
        html,
        new RegExp(`name="name" value="${scenario.expected}"`),
      );

      const before = await library.list();
      const preserved = before.entries.map(({ id, name, text }) => ({
        id,
        name,
        text,
      }));
      const submitted = await submitSaveQuestion(
        question,
        {
          action: [SAVE_QUESTION_ACTION],
          choice: ["save"],
          name: [question.suggestedName],
          selected: [String(scenarioIndex)],
        },
        (text, origin) => library.put(text, origin),
      );
      assert.equal(submitted.result.status, "saved");

      const reopened = openBeltLibrary({
        root,
        read: (text) => readBelt(text, "local"),
        now: () => new Date(time),
      });
      const after = await reopened.list();
      assert.equal(after.unreadable.length, 0);
      assert.equal(after.entries.length, preserved.length + 1);
      for (const entry of preserved) {
        assert.deepEqual(
          after.entries.find(({ id }) => id === entry.id),
          {
            ...entry,
            origin: "saved",
            storedAt: time,
            version: "1.0.0",
          },
        );
      }
      const saved = after.entries.find(
        ({ name }) => name === scenario.expected,
      );
      assert.ok(saved);
      assert.equal(saved.name, scenario.expected);
      const parsed = readBelt(saved.text, "local");
      assert.equal(parsed.ok, true);
      assert.equal(parsed.belt.name, scenario.expected);
      assert.deepEqual(parsed.belt.items, [
        scenarioIndex === 0 ? firstItem : secondItem,
      ]);
    }
  });
});

test("dismissing a crowded-name question makes zero library writes", async () => {
  await withLibrary(async (library) => {
    const question = buildSaveQuestion({
      candidates,
      events: candidates.map(({ ref }) => ({
        type: "use",
        item: ref,
        time,
        round: 1,
      })),
      job: "!!!",
      takenNames: [
        "MY-BELT",
        ...Array.from({ length: 8 }, (_, index) => `my-belt-${index + 2}`),
      ],
    });
    let writes = 0;
    const submitted = await submitSaveQuestion(
      question,
      {
        action: [SAVE_QUESTION_ACTION],
        choice: ["not-now"],
        name: [question.suggestedName],
        selected: ["0", "1"],
      },
      async (text, origin) => {
        writes++;
        return library.put(text, origin);
      },
    );
    assert.equal(submitted.result.status, "not-saved");
    assert.equal(writes, 0);
    assert.equal((await library.list()).entries.length, 0);
  });
});
