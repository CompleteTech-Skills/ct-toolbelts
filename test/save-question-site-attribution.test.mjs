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
import { describeSaveQuestionSiteAttribution } from "../packages/picker/src/save-question-site-attribution.ts";

const TIME = "2026-12-30T10:00:00.000Z";
const items = [
  {
    kind: "skill",
    name: "same-label",
    repo: "github.com/example/skills",
    path: "skills/alpha",
    commit: "a".repeat(40),
    found_on: ["skills.sh", "skillsmp"],
  },
  {
    kind: "skill",
    name: "same-label",
    repo: "github.com/example/skills",
    path: "skills/beta",
    commit: "b".repeat(40),
    found_on: ["skills.sh"],
  },
  {
    kind: "skill",
    name: "same-label",
    repo: "github.com/example/skills",
    path: "other/alpha",
    commit: "c".repeat(40),
    found_on: ["skillsmp"],
  },
  {
    kind: "skill",
    name: "no-source",
    repo: "github.com/example/skills",
    path: "skills/no-source",
    commit: "d".repeat(40),
  },
  {
    kind: "tool",
    server: "same-label",
    package: "npm:@example/same-label@1.0.0",
    tools: [{ name: "lookup", fingerprint: `sha256:${"e".repeat(64)}` }],
  },
];

function makeQuestion() {
  return buildSaveQuestion({
    candidates: items.map((item, index) => ({
      ref: { kind: item.kind, id: `${item.kind}:${index}` },
      item,
    })),
    events: items.slice(0, 1).map(() => ({
      type: "use",
      item: { kind: "skill", id: "skill:0" },
      time: TIME,
      round: 1,
    })),
    job: "attribution",
    takenNames: [],
  });
}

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

async function tempLibrary(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "site-attribution-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return makeLibrary(join(root, "library"));
}

test("site attribution follows selected skills and saved file; cancellation writes nothing", async (t) => {
  const question = makeQuestion();
  // Mark a tool with the same display label to ensure kind, not label, controls attribution.
  question.items[4].label = question.items[0].label;
  const selected = question.items.map((entry) => entry.ref);
  const attribution = describeSaveQuestionSiteAttribution(question, selected);
  assert.deepEqual(attribution.sites, [
    {
      site: "skills.sh",
      folders: [
        { name: "same-label", path: "skills/alpha" },
        { name: "same-label", path: "skills/beta" },
      ],
    },
    {
      site: "skillsmp",
      folders: [
        { name: "same-label", path: "skills/alpha" },
        { name: "same-label", path: "other/alpha" },
      ],
    },
  ]);
  assert.deepEqual(attribution.unspecifiedSkills, [
    { name: "no-source", path: "skills/no-source" },
  ]);
  assert.deepEqual(attribution.selectedTools, ["same-label (lookup)"]);

  const withUsedOnly = describeSaveQuestionSiteAttribution(question);
  assert.deepEqual(
    withUsedOnly.sites.map(({ site }) => site),
    ["skills.sh", "skillsmp"],
  );
  assert.deepEqual(
    withUsedOnly.sites[0].folders.map(({ path }) => path),
    ["skills/alpha"],
  );
  const afterUncheck = describeSaveQuestionSiteAttribution(
    question,
    selected.slice(1),
  );
  assert.deepEqual(
    afterUncheck.sites[0].folders.map(({ path }) => path),
    ["skills/beta"],
  );
  assert.equal(afterUncheck.selectedTools.length, 1);
  const afterIncludeUnused = describeSaveQuestionSiteAttribution(question, [
    question.items[1].ref,
  ]);
  assert.deepEqual(afterIncludeUnused.sites, [
    {
      site: "skills.sh",
      folders: [{ name: "same-label", path: "skills/beta" }],
    },
  ]);

  const preview = renderPage(saveQuestionView(question, { selected }));
  assert.match(preview, /Discovery sites recorded for selected skills/);
  assert.match(
    preview,
    /Discovery sites are informational labels and do not grant trust/,
  );
  assert.match(preview, /Selected skills without found_on/);
  assert.match(preview, /Selected tools \(no skill discovery sites\)/);

  const library = await tempLibrary(t);
  const cancel = await submitSaveQuestion(
    question,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["not-now"],
      name: ["site-attribution"],
      selected: ["0", "1", "2", "3", "4"],
    },
    (text, origin) => library.put(text, origin),
  );
  assert.equal(cancel.result.status, "not-saved");
  assert.deepEqual((await library.list()).entries, []);

  const saved = await submitSaveQuestion(
    question,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["site-attribution"],
      selected: ["0", "1", "2", "3", "4"],
    },
    (text, origin) => library.put(text, origin),
  );
  assert.equal(saved.result.status, "saved");
  const entries = (await library.list()).entries;
  assert.equal(entries.length, 1);
  const stored = await library.get(entries[0].id);
  assert.ok(stored);
  const parsed = readBelt(stored.text, "local");
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.belt.items, items);
});
