import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  SAVE_QUESTION_ACTION,
  saveQuestionView,
  submitSaveQuestion,
} from "../packages/picker/src/save-belt-screen.ts";

const TIME = "2026-12-30T10:00:00.000Z";
const skills = [
  {
    kind: "skill",
    name: "site-check",
    repo: "github.com/example/skills",
    path: "skills/alpha",
    commit: "a".repeat(40),
  },
  {
    kind: "skill",
    name: "site-check",
    repo: "github.com/example/skills",
    path: "skills/beta",
    commit: "b".repeat(40),
  },
  {
    kind: "skill",
    name: "site-check",
    repo: "github.com/another/skills",
    path: "skills/alpha",
    commit: "c".repeat(40),
  },
];
const tool = {
  kind: "tool",
  server: "site-tools",
  package: "npm:@example/site-tools@1.2.3",
  tools: [{ name: "check_links", fingerprint: `sha256:${"1".repeat(64)}` }],
};

function makeLibrary(root) {
  return openBeltLibrary({
    root,
    read: (text) => {
      const parsed = readBelt(text, "local");
      return parsed.ok
        ? {
            ok: true,
            belt: { name: parsed.belt.name, version: parsed.belt.version },
          }
        : { ok: false, problems: parsed.problems };
    },
    now: () => new Date(TIME),
  });
}

test("save question disambiguates colliding skill names and saves the selected reference", async (t) => {
  const candidates = [...skills, tool].map((item, index) => ({
    ref: { kind: item.kind, id: `${item.kind}:${index}` },
    item,
  }));
  const question = buildSaveQuestion({
    candidates,
    events: [
      {
        type: "use",
        item: { kind: "skill", id: "skill:1" },
        time: TIME,
        round: 1,
      },
    ],
    takenNames: [],
  });

  assert.deepEqual(
    question.items.map(({ label }) => label),
    [
      "site-check — github.com/example/skills/skills/alpha",
      "site-check — github.com/example/skills/skills/beta",
      "site-check — github.com/another/skills",
      "site-tools/check_links",
    ],
  );
  assert.deepEqual(
    question.items.map(({ checked }) => checked),
    [false, true, false, false],
  );
  const html = renderPage(saveQuestionView(question));
  for (const label of question.items.map(({ label }) => label)) {
    assert.ok(html.includes(label));
  }

  const root = await realpath(
    await mkdtemp(join(tmpdir(), "save-disambiguation-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const library = makeLibrary(join(root, "library"));
  let writes = 0;
  const put = (text, origin) => {
    writes++;
    return library.put(text, origin);
  };

  const cancelled = await submitSaveQuestion(
    question,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["not-now"],
      name: ["one-skill"],
      selected: ["1"],
    },
    put,
  );
  assert.equal(cancelled.result.status, "not-saved");
  assert.equal(writes, 0);
  assert.deepEqual((await library.list()).entries, []);

  const saved = await submitSaveQuestion(
    question,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["one-skill"],
      selected: ["1"],
    },
    put,
  );
  assert.equal(saved.result.status, "saved");
  assert.equal(writes, 1);
  const entries = (await library.list()).entries;
  assert.equal(entries.length, 1);
  const stored = await library.get(entries[0].id);
  assert.ok(stored);
  const parsed = readBelt(stored.text, "local");
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.belt.items, [skills[1]]);
});
