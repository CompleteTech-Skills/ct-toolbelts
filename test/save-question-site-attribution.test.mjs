import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import {
  PICKER_SCRIPT,
  renderPage,
} from "../packages/picker/src/picker-view.ts";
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
        {
          name: "same-label",
          path: "skills/alpha",
          repo: "github.com/example/skills",
          index: 0,
        },
        {
          name: "same-label",
          path: "skills/beta",
          repo: "github.com/example/skills",
          index: 1,
        },
      ],
    },
    {
      site: "skillsmp",
      folders: [
        {
          name: "same-label",
          path: "skills/alpha",
          repo: "github.com/example/skills",
          index: 0,
        },
        {
          name: "same-label",
          path: "other/alpha",
          repo: "github.com/example/skills",
          index: 2,
        },
      ],
    },
  ]);
  assert.deepEqual(attribution.unspecifiedSkills, [
    {
      name: "no-source",
      path: "skills/no-source",
      repo: "github.com/example/skills",
      index: 3,
    },
  ]);
  assert.deepEqual(attribution.selectedTools, [
    { text: "same-label (lookup)", index: 4 },
  ]);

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
      folders: [
        {
          name: "same-label",
          path: "skills/beta",
          repo: "github.com/example/skills",
          index: 1,
        },
      ],
    },
  ]);

  const secondRepo = structuredClone(question);
  secondRepo.items.push({
    ...secondRepo.items[1],
    ref: { kind: "skill", id: "skill:other-repo" },
    item: {
      ...secondRepo.items[1].item,
      repo: "github.com/another/skills",
      path: "skills/beta",
    },
  });
  const acrossRepos = describeSaveQuestionSiteAttribution(secondRepo, [
    secondRepo.items[1].ref,
    secondRepo.items[5].ref,
  ]);
  assert.deepEqual(
    acrossRepos.sites[0].folders.map(({ repo, path }) => `${repo}:${path}`),
    [
      "github.com/example/skills:skills/beta",
      "github.com/another/skills:skills/beta",
    ],
  );

  const preview = renderPage(saveQuestionView(question, { selected }));
  assert.match(preview, /Discovery sites recorded for selected skills/);
  assert.match(
    preview,
    /Discovery sites are informational labels and do not grant trust/,
  );
  assert.match(preview, /Selected skills without found_on/);
  assert.match(preview, /Selected tools \(no skill discovery sites\)/);
  assert.match(preview, /data-save-attribution-item="0"/);
  assert.match(PICKER_SCRIPT, /document\.addEventListener\("change"/);
  assert.match(PICKER_SCRIPT, /updateSaveAttribution\(input\.form\)/);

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

test("picker script updates attribution rows when selected checkboxes change", () => {
  const listeners = new Map();
  const firstItem = {
    hidden: false,
    getAttribute: () => "0",
  };
  const secondItem = {
    hidden: true,
    getAttribute: () => "1",
  };
  const group = {
    hidden: false,
    querySelector: () =>
      [firstItem, secondItem].some((item) => !item.hidden) ? {} : null,
  };
  class Form {}
  class Input {}
  const form = new Form();
  form.querySelectorAll = (selector) => {
    if (selector === 'input[name="selected"]:checked') {
      return [{ value: "1" }];
    }
    if (selector === "[data-save-attribution-item]") {
      return [firstItem, secondItem];
    }
    if (selector === "[data-save-attribution-group]") return [group];
    return [];
  };
  const document = {
    addEventListener: (type, listener) => listeners.set(type, listener),
    querySelectorAll: () => [],
  };
  runInNewContext(PICKER_SCRIPT, {
    document,
    HTMLFormElement: Form,
    HTMLInputElement: Input,
    Set,
    Array,
  });

  const changed = new Input();
  changed.name = "selected";
  changed.form = form;
  listeners.get("change")({ target: changed });
  assert.equal(firstItem.hidden, true);
  assert.equal(secondItem.hidden, false);
  assert.equal(group.hidden, false);
});

test("picker script loads without querying forms and attribution groups start hidden when empty", () => {
  assert.doesNotThrow(() =>
    runInNewContext(PICKER_SCRIPT, {
      document: { addEventListener() {} },
      HTMLFormElement: class Form {},
      HTMLInputElement: class Input {},
      Set,
      Array,
    }),
  );

  const question = makeQuestion();
  const html = renderPage(saveQuestionView(question, { selected: [] }));
  const groups = [
    ...html.matchAll(/<section(?=[^>]*data-save-attribution-group)[^>]*>/g),
  ];
  assert.ok(groups.length > 0);
  assert.ok(groups.every(([tag]) => /\shidden(?:="")?(?:\s|>)/.test(tag)));
});
