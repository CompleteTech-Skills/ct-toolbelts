import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { SAVE_QUESTION_ACTION } from "../packages/picker/src/save-belt-screen.ts";
import {
  PREVIEW_USED_CHOICE,
  RESTORE_USED_CHOICE,
  originalUsedItemRefs,
  saveQuestionWithRestoreUsedView,
  submitSaveQuestionWithRestoreUsed,
  summarizeRestoreUsed,
} from "../packages/picker/src/save-question-restore-used.ts";
import { describeSaveQuestionSiteAttribution } from "../packages/picker/src/save-question-site-attribution.ts";

const TIME = "2026-12-30T10:00:00.000Z";

const FIXTURE_CANDIDATES = [
  {
    ref: { kind: "skill", id: "skill:alpha" },
    used: true,
    item: {
      kind: "skill",
      name: "shared-skill",
      repo: "github.com/example/skills",
      path: "skills/alpha",
      commit: "a".repeat(40),
      found_on: ["skills.sh", "skillsmp"],
    },
  },
  {
    ref: { kind: "skill", id: "skill:beta" },
    used: false,
    item: {
      kind: "skill",
      name: "shared-skill",
      repo: "github.com/example/skills",
      path: "skills/beta",
      commit: "b".repeat(40),
      found_on: ["skills.sh", "agentskills"],
    },
  },
  {
    ref: { kind: "skill", id: "skill:gamma" },
    used: true,
    item: {
      kind: "skill",
      name: "shared-skill",
      repo: "github.com/example/skills",
      path: "other/gamma",
      commit: "c".repeat(40),
      found_on: ["skillsmp"],
    },
  },
  {
    ref: { kind: "skill", id: "skill:local-only" },
    used: false,
    item: {
      kind: "skill",
      name: "local-only",
      repo: "github.com/example/skills",
      path: "skills/local-only",
      commit: "d".repeat(40),
    },
  },
  {
    ref: { kind: "tool", id: "tool:search-docs" },
    used: true,
    item: {
      kind: "tool",
      server: "docs-server",
      package: "npm:@example/docs-server@1.0.0",
      tools: [{ name: "search_docs", fingerprint: `sha256:${"1".repeat(64)}` }],
    },
  },
  {
    ref: { kind: "tool", id: "tool:write-docs" },
    used: false,
    item: {
      kind: "tool",
      server: "docs-server",
      package: "npm:@example/docs-server@1.0.0",
      tools: [{ name: "write_docs", fingerprint: `sha256:${"2".repeat(64)}` }],
    },
  },
  {
    ref: { kind: "tool", id: "tool:export-docs" },
    used: true,
    item: {
      kind: "tool",
      server: "docs-server",
      package: "npm:@example/docs-server@1.0.0",
      tools: [{ name: "export_docs", fingerprint: `sha256:${"3".repeat(64)}` }],
    },
  },
];

function makeQuestion(candidates = FIXTURE_CANDIDATES) {
  const events = candidates.flatMap((entry) => {
    const load = {
      type: "load",
      item: entry.ref,
      cause: entry.used ? "user" : "automatic",
      time: TIME,
      round: 1,
    };
    if (!entry.used) return [load];
    return [load, { type: "use", item: entry.ref, time: TIME, round: 1 }];
  });
  return buildSaveQuestion({
    candidates: candidates.map(({ ref, item }) => ({ ref, item })),
    events,
    job: "Docs review",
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
    await mkdtemp(join(tmpdir(), "save-site-attr-restore-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return makeLibrary(join(root, "library"));
}

function decodeHtmlAttr(value) {
  return value
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function checkedIndexes(html) {
  return [...html.matchAll(/name="selected" value="(\d+)" checked/g)].map(
    (match) => Number(match[1]),
  );
}

function parseAttributionControls(html) {
  const match = html.match(/data-save-attribution="([^"]*)"/);
  assert.ok(match, "expected data-save-attribution attribute on form");
  return JSON.parse(decodeHtmlAttr(match[1]));
}

function visibleAttributionIndexes(html) {
  const visible = [];
  for (const match of html.matchAll(
    /<li(?=[^>]*data-save-attribution-item="(\d+)")([^>]*)>/g,
  )) {
    const attrs = match[2];
    if (!/\shidden(?:="")?(?:\s|>|$)/.test(attrs)) {
      visible.push(Number(match[1]));
    }
  }
  return visible.sort((a, b) => a - b);
}

function visibleGroupCount(html) {
  let count = 0;
  for (const match of html.matchAll(
    /<section(?=[^>]*data-save-attribution-group)([^>]*)>/g,
  )) {
    const attrs = match[1];
    if (!/\shidden(?:="")?(?:\s|>|$)/.test(attrs)) {
      count++;
    }
  }
  return count;
}

function expectedVisibleAttributionIndexes(html, selectedIndexes) {
  const controls = parseAttributionControls(html);
  const expected = new Set();
  const includedFolders = new Set();
  for (const index of selectedIndexes) {
    const control = controls[index];
    assert.ok(control, `missing attribution control for index ${index}`);
    if (control.folder !== undefined) {
      if (includedFolders.has(control.folder)) continue;
      includedFolders.add(control.folder);
    }
    for (const attrIndex of control.indexes) {
      expected.add(attrIndex);
    }
  }
  return [...expected].sort((a, b) => a - b);
}

function assertPreviewMatchesChecked(html, expectedChecked) {
  const actualChecked = checkedIndexes(html);
  assert.deepEqual(actualChecked, expectedChecked);
  assert.deepEqual(
    visibleAttributionIndexes(html),
    expectedVisibleAttributionIndexes(html, expectedChecked),
  );
}

function selectedIndexesFromAttribution(attribution) {
  const indexes = new Set();
  for (const { folders } of attribution.sites) {
    for (const folder of folders) indexes.add(folder.index);
  }
  for (const folder of attribution.unspecifiedSkills) {
    indexes.add(folder.index);
  }
  for (const tool of attribution.selectedTools) {
    indexes.add(tool.index);
  }
  return [...indexes].sort((a, b) => a - b);
}

test("save question site attribution follows used defaults, manual change, restore, dismiss, and explicit save", async (t) => {
  const question = makeQuestion();
  const originalSnapshot = structuredClone(question);
  const library = await tempLibrary(t);
  const put = (text, origin) => library.put(text, origin);

  // Initial used-item defaults: alpha (0), gamma (2), search_docs (4), export_docs (6).
  const initialRefs = originalUsedItemRefs(question);
  assert.deepEqual(
    question.items.map((item) => item.checked),
    [true, false, true, false, true, false, true],
  );
  assert.deepEqual(
    initialRefs,
    [0, 2, 4, 6].map((i) => question.items[i].ref),
  );

  const initialAttribution = describeSaveQuestionSiteAttribution(question);
  assert.deepEqual(initialAttribution.sites, [
    {
      site: "skills.sh",
      folders: [
        {
          name: "shared-skill",
          path: "skills/alpha",
          repo: "github.com/example/skills",
          index: 0,
        },
      ],
    },
    {
      site: "skillsmp",
      folders: [
        {
          name: "shared-skill",
          path: "skills/alpha",
          repo: "github.com/example/skills",
          index: 0,
        },
        {
          name: "shared-skill",
          path: "other/gamma",
          repo: "github.com/example/skills",
          index: 2,
        },
      ],
    },
  ]);
  assert.deepEqual(initialAttribution.unspecifiedSkills, []);
  assert.deepEqual(initialAttribution.selectedTools, [
    { text: "docs-server (search_docs)", index: 4 },
    { text: "docs-server (export_docs)", index: 6 },
  ]);
  assert.deepEqual(
    selectedIndexesFromAttribution(initialAttribution),
    [0, 2, 4, 6],
  );

  const initialHtml = renderPage(saveQuestionWithRestoreUsedView(question));
  assertPreviewMatchesChecked(initialHtml, [0, 2, 4, 6]);
  assert.equal(visibleGroupCount(initialHtml), 3);

  // Manual selection change: uncheck alpha (0) and export_docs (6), check beta (1), local-only (3), write_docs (5).
  const manualSelected = ["1", "2", "3", "4", "5"];
  const preview = await submitSaveQuestionWithRestoreUsed(
    question,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: [PREVIEW_USED_CHOICE],
      name: ["custom-attribution-belt"],
      selected: manualSelected,
    },
    put,
  );
  assert.equal(preview.action, "previewed");
  assert.equal(preview.restored, false);
  assert.equal(preview.result, null);
  assert.deepEqual((await library.list()).entries, []);
  assert.deepEqual(
    preview.summary.willReCheck.map(({ ref }) => ref.id),
    ["skill:alpha", "tool:export-docs"],
  );
  assert.deepEqual(
    preview.summary.willUncheck.map(({ ref }) => ref.id),
    ["skill:beta", "skill:local-only", "tool:write-docs"],
  );

  const manualAttribution = describeSaveQuestionSiteAttribution(
    question,
    preview.summary.currentSelectedRefs,
  );
  assert.deepEqual(manualAttribution.sites, [
    {
      site: "skills.sh",
      folders: [
        {
          name: "shared-skill",
          path: "skills/beta",
          repo: "github.com/example/skills",
          index: 1,
        },
      ],
    },
    {
      site: "agentskills",
      folders: [
        {
          name: "shared-skill",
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
          name: "shared-skill",
          path: "other/gamma",
          repo: "github.com/example/skills",
          index: 2,
        },
      ],
    },
  ]);
  assert.deepEqual(manualAttribution.unspecifiedSkills, [
    {
      name: "local-only",
      path: "skills/local-only",
      repo: "github.com/example/skills",
      index: 3,
    },
  ]);
  assert.deepEqual(manualAttribution.selectedTools, [
    { text: "docs-server (search_docs)", index: 4 },
    { text: "docs-server (write_docs)", index: 5 },
  ]);
  assert.deepEqual(
    selectedIndexesFromAttribution(manualAttribution),
    [1, 2, 3, 4, 5],
  );

  const previewHtml = renderPage(preview.view);
  assert.match(previewHtml, /name="name" value="custom-attribution-belt"/);
  assertPreviewMatchesChecked(previewHtml, [1, 2, 3, 4, 5]);
  assert.equal(visibleGroupCount(previewHtml), 5);

  // Restore original used set; belt name is kept and nothing is written.
  const restored = await submitSaveQuestionWithRestoreUsed(
    question,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: [RESTORE_USED_CHOICE],
      name: ["custom-attribution-belt"],
      selected: manualSelected,
    },
    put,
  );
  assert.equal(restored.action, "restored");
  assert.equal(restored.restored, true);
  assert.equal(restored.result, null);
  assert.equal(restored.summary.hasChanges, false);
  assert.deepEqual(restored.summary.currentSelectedRefs, initialRefs);
  assert.deepEqual((await library.list()).entries, []);
  assert.deepEqual(question, originalSnapshot);

  const restoredAttribution = describeSaveQuestionSiteAttribution(
    question,
    restored.summary.currentSelectedRefs,
  );
  assert.deepEqual(restoredAttribution, initialAttribution);
  assert.deepEqual(
    selectedIndexesFromAttribution(restoredAttribution),
    [0, 2, 4, 6],
  );

  const restoredHtml = renderPage(restored.view);
  assert.match(restoredHtml, /name="name" value="custom-attribution-belt"/);
  assertPreviewMatchesChecked(restoredHtml, [0, 2, 4, 6]);
  assert.equal(visibleGroupCount(restoredHtml), 3);

  // Dismissing with either choice writes nothing.
  for (const [choice, expectedStatus] of [
    ["not-now", "not-saved"],
    ["never-in-project", "opt-out"],
  ]) {
    const dismissed = await submitSaveQuestionWithRestoreUsed(
      question,
      {
        action: [SAVE_QUESTION_ACTION],
        choice: [choice],
        name: ["custom-attribution-belt"],
        selected: checkedIndexes(restoredHtml).map(String),
      },
      put,
    );
    assert.equal(dismissed.action, "answered");
    assert.equal(dismissed.restored, false);
    assert.equal(dismissed.result?.status, expectedStatus);
    assert.deepEqual((await library.list()).entries, []);
  }

  // Explicit save writes only restored entries and regroups selected tools under docs-server.
  const saved = await submitSaveQuestionWithRestoreUsed(
    question,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["custom-attribution-belt"],
      selected: checkedIndexes(restoredHtml).map(String),
    },
    put,
  );
  assert.equal(saved.action, "answered");
  assert.equal(saved.restored, false);
  assert.equal(saved.result?.status, "saved");

  const entries = (await library.list()).entries;
  assert.equal(entries.length, 1);
  const stored = await library.get(entries[0].id);
  assert.ok(stored);
  const parsed = readBelt(stored.text, "local");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.belt.name, "custom-attribution-belt");
  assert.deepEqual(parsed.belt.items, [
    FIXTURE_CANDIDATES[0].item,
    FIXTURE_CANDIDATES[2].item,
    {
      kind: "tool",
      server: "docs-server",
      package: "npm:@example/docs-server@1.0.0",
      tools: [
        FIXTURE_CANDIDATES[4].item.tools[0],
        FIXTURE_CANDIDATES[6].item.tools[0],
      ],
    },
  ]);
});

test("regrouping all server tools keeps distinct attribution indexes before and after restore", async (t) => {
  const question = makeQuestion();
  const library = await tempLibrary(t);
  const put = (text, origin) => library.put(text, origin);

  const allServerTools = ["0", "4", "5", "6"];
  const preview = await submitSaveQuestionWithRestoreUsed(
    question,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: [PREVIEW_USED_CHOICE],
      name: ["all-docs-tools"],
      selected: allServerTools,
    },
    put,
  );
  const allToolsAttr = describeSaveQuestionSiteAttribution(
    question,
    preview.summary.currentSelectedRefs,
  );
  assert.deepEqual(allToolsAttr.selectedTools, [
    { text: "docs-server (search_docs)", index: 4 },
    { text: "docs-server (write_docs)", index: 5 },
    { text: "docs-server (export_docs)", index: 6 },
  ]);
  assertPreviewMatchesChecked(renderPage(preview.view), [0, 4, 5, 6]);

  // Restore drops write_docs (5) and brings back gamma (2).
  const restored = await submitSaveQuestionWithRestoreUsed(
    question,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: [RESTORE_USED_CHOICE],
      name: ["all-docs-tools"],
      selected: allServerTools,
    },
    put,
  );
  const restoredAttr = describeSaveQuestionSiteAttribution(
    question,
    restored.summary.currentSelectedRefs,
  );
  assert.deepEqual(restoredAttr.selectedTools, [
    { text: "docs-server (search_docs)", index: 4 },
    { text: "docs-server (export_docs)", index: 6 },
  ]);
  assertPreviewMatchesChecked(renderPage(restored.view), [0, 2, 4, 6]);

  // Unchecking all tools hides the tools attribution group without touching skills.
  const noToolsPreview = await submitSaveQuestionWithRestoreUsed(
    question,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: [PREVIEW_USED_CHOICE],
      name: ["skills-only"],
      selected: ["0", "2"],
    },
    put,
  );
  const noToolsAttr = describeSaveQuestionSiteAttribution(
    question,
    noToolsPreview.summary.currentSelectedRefs,
  );
  assert.deepEqual(noToolsAttr.selectedTools, []);
  const noToolsHtml = renderPage(noToolsPreview.view);
  assertPreviewMatchesChecked(noToolsHtml, [0, 2]);
  assert.equal(visibleGroupCount(noToolsHtml), 2);
  assert.deepEqual((await library.list()).entries, []);
});

test("manual selection save round-trips only checked skills and regrouped tools", async (t) => {
  const question = makeQuestion();
  const library = await tempLibrary(t);
  const put = (text, origin) => library.put(text, origin);

  const selected = ["1", "3", "5"];
  const preview = await submitSaveQuestionWithRestoreUsed(
    question,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: [PREVIEW_USED_CHOICE],
      name: ["manual-subset"],
      selected,
    },
    put,
  );
  const attr = describeSaveQuestionSiteAttribution(
    question,
    preview.summary.currentSelectedRefs,
  );
  assert.deepEqual(selectedIndexesFromAttribution(attr), [1, 3, 5]);
  assert.deepEqual(attr.unspecifiedSkills, [
    {
      name: "local-only",
      path: "skills/local-only",
      repo: "github.com/example/skills",
      index: 3,
    },
  ]);
  assert.deepEqual(attr.selectedTools, [
    { text: "docs-server (write_docs)", index: 5 },
  ]);
  assertPreviewMatchesChecked(renderPage(preview.view), [1, 3, 5]);

  const saved = await submitSaveQuestionWithRestoreUsed(
    question,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["manual-subset"],
      selected,
    },
    put,
  );
  assert.equal(saved.result?.status, "saved");
  const entries = (await library.list()).entries;
  assert.equal(entries.length, 1);
  const stored = await library.get(entries[0].id);
  assert.ok(stored);
  const parsed = readBelt(stored.text, "local");
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.belt.items, [
    FIXTURE_CANDIDATES[1].item,
    FIXTURE_CANDIDATES[3].item,
    FIXTURE_CANDIDATES[5].item,
  ]);
});

test("restoring an empty original used set clears attribution and refuses empty save", async (t) => {
  const question = makeQuestion(
    FIXTURE_CANDIDATES.map((entry) => ({ ...entry, used: false })),
  );
  const library = await tempLibrary(t);
  const put = (text, origin) => library.put(text, origin);

  const preview = await submitSaveQuestionWithRestoreUsed(
    question,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: [PREVIEW_USED_CHOICE],
      name: ["empty-defaults"],
      selected: ["0", "3", "4"],
    },
    put,
  );
  assert.deepEqual(
    selectedIndexesFromAttribution(
      describeSaveQuestionSiteAttribution(
        question,
        preview.summary.currentSelectedRefs,
      ),
    ),
    [0, 3, 4],
  );
  assertPreviewMatchesChecked(renderPage(preview.view), [0, 3, 4]);

  const restored = await submitSaveQuestionWithRestoreUsed(
    question,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: [RESTORE_USED_CHOICE],
      name: ["empty-defaults"],
      selected: ["0", "3", "4"],
    },
    put,
  );
  assert.equal(restored.restored, true);
  assert.equal(summarizeRestoreUsed(question, []).hasChanges, false);
  const emptyAttr = describeSaveQuestionSiteAttribution(
    question,
    restored.summary.currentSelectedRefs,
  );
  assert.deepEqual(emptyAttr, {
    sites: [],
    unspecifiedSkills: [],
    selectedTools: [],
  });
  const restoredHtml = renderPage(restored.view);
  assertPreviewMatchesChecked(restoredHtml, []);
  assert.equal(visibleGroupCount(restoredHtml), 0);

  const saveAttempt = await submitSaveQuestionWithRestoreUsed(
    question,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["empty-defaults"],
      selected: [],
    },
    put,
  );
  assert.equal(saveAttempt.result?.status, "invalid");
  assert.deepEqual((await library.list()).entries, []);
});
