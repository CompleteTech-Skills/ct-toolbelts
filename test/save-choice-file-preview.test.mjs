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
  submitSaveQuestion,
} from "../packages/picker/src/save-belt-screen.ts";
import {
  previewSaveChoiceFile,
  previewSaveChoiceFileFromValues,
  saveChoiceFilePreviewFragment,
  saveChoiceFilePreviewView,
} from "../packages/picker/src/save-choice-file-preview.ts";

const TIME = "2026-12-30T10:00:00.000Z";
const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const COMMIT_C = "c".repeat(40);
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;
const FP_3 = `sha256:${"3".repeat(64)}`;
const SERVER_URL = "https://example.com/docs-mcp";

const usedSkillRef = { kind: "skill", id: "skill:used" };
const unusedSkillRef = { kind: "skill", id: "skill:unused" };
const toolReadRef = { kind: "tool", id: "tool:read_doc" };
const toolSearchRef = { kind: "tool", id: "tool:search_doc" };
const localToolRef = { kind: "tool", id: "tool:local_helper" };

function baseQuestion() {
  return buildSaveQuestion({
    candidates: [
      {
        ref: usedSkillRef,
        item: {
          kind: "skill",
          name: "used-skill",
          repo: "github.com/example/skills",
          path: "skills/used-skill",
          commit: COMMIT_A,
        },
      },
      {
        ref: unusedSkillRef,
        item: {
          kind: "skill",
          name: "unused-skill",
          repo: "github.com/example/skills",
          path: "skills/unused-skill",
          commit: COMMIT_B,
        },
      },
      {
        ref: toolReadRef,
        item: {
          kind: "tool",
          server: "docs-server",
          url: SERVER_URL,
          tools: [{ name: "read_doc", fingerprint: FP_1 }],
        },
      },
      {
        ref: toolSearchRef,
        item: {
          kind: "tool",
          server: "docs-server",
          url: SERVER_URL,
          tools: [{ name: "search_doc", fingerprint: FP_2 }],
        },
      },
      {
        ref: localToolRef,
        item: {
          kind: "tool",
          server: "local-notes",
          tools: [{ name: "list_notes", fingerprint: FP_3 }],
        },
      },
    ],
    events: [
      { type: "use", item: usedSkillRef, time: TIME, round: 1 },
      {
        type: "load",
        item: unusedSkillRef,
        time: TIME,
        round: 1,
        cause: "user",
      },
      { type: "use", item: toolReadRef, time: TIME, round: 1 },
      {
        type: "load",
        item: toolSearchRef,
        time: TIME,
        round: 1,
        cause: "user",
      },
      { type: "load", item: localToolRef, time: TIME, round: 1, cause: "user" },
    ],
    job: "docs check",
    takenNames: [],
  });
}

function formValues(selectedIndexes, name, choice = "save") {
  return {
    action: [SAVE_QUESTION_ACTION],
    choice: [choice],
    name: [name],
    selected: selectedIndexes.map((index) => String(index)),
  };
}

async function withTempLibrary(fn) {
  const raw = await mkdtemp(join(tmpdir(), "ct-save-choice-file-preview-"));
  const root = await realpath(raw);
  const library = openBeltLibrary({
    root,
    read: (text) => readBelt(text, "local"),
    now: () => new Date(TIME),
  });
  try {
    await fn(library);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("checked defaults match an explicit save into a temporary library", async () => {
  await withTempLibrary(async (library) => {
    const q = baseQuestion();
    const preview = await previewSaveChoiceFile(q);

    assert.equal(preview.status, "ready");
    assert.equal(preview.name, "docs-check");
    assert.equal(preview.version, "1.0.0");
    assert.deepEqual(preview.problems, []);
    assert.deepEqual(preview.selected, [usedSkillRef, toolReadRef]);
    assert.ok(preview.text !== null);

    const parsed = JSON.parse(preview.text);
    assert.deepEqual(
      parsed.items.map((item) => item.kind),
      ["skill", "tool"],
    );

    const checkedIndices = q.items.flatMap((item, index) =>
      item.checked ? [index] : [],
    );
    const saved = await submitSaveQuestion(
      q,
      formValues(checkedIndices, preview.name),
      (text, origin) => library.put(text, origin),
    );
    assert.equal(saved.result.status, "saved");
    const entry = await library.get(saved.result.id);
    assert.ok(entry);
    assert.equal(preview.text, entry.text);
    assert.equal(preview.name, entry.name);
    assert.equal(preview.version, entry.version);
  });
});

test("manually included unused skill matches explicit save output", async () => {
  await withTempLibrary(async (library) => {
    const q = baseQuestion();
    const preview = await previewSaveChoiceFile(q, {
      name: "docs-with-unused",
      selected: [usedSkillRef, unusedSkillRef],
    });

    assert.equal(preview.status, "ready");
    assert.equal(preview.name, "docs-with-unused");
    assert.equal(preview.version, "1.0.0");
    assert.deepEqual(preview.problems, []);
    assert.ok(preview.text !== null);

    const saved = await submitSaveQuestion(
      q,
      formValues([0, 1], "docs-with-unused"),
      (text, origin) => library.put(text, origin),
    );
    assert.equal(saved.result.status, "saved");
    const entry = await library.get(saved.result.id);
    assert.ok(entry);
    assert.equal(preview.text, entry.text);
  });
});

test("state selections follow the rendered checkbox order", async () => {
  const firstRef = { kind: "skill", id: "skill:first" };
  const secondRef = { kind: "skill", id: "skill:second" };
  const q = buildSaveQuestion({
    candidates: [
      {
        ref: firstRef,
        item: {
          kind: "skill",
          name: "first-name",
          repo: "github.com/example/skills",
          path: "skills/shared",
          commit: COMMIT_A,
        },
      },
      {
        ref: secondRef,
        item: {
          kind: "skill",
          name: "second-name",
          repo: "github.com/example/skills",
          path: "skills/shared",
          commit: COMMIT_A,
        },
      },
    ],
    events: [
      { type: "use", item: firstRef, time: TIME, round: 1 },
      { type: "use", item: secondRef, time: TIME, round: 1 },
    ],
    job: "selection order",
    takenNames: [],
  });

  const preview = await previewSaveChoiceFile(q, {
    name: "selection-order",
    selected: [secondRef, firstRef],
  });
  let savedText = null;
  const saved = await submitSaveQuestion(
    q,
    formValues([0, 1], "selection-order"),
    async (text) => {
      savedText = text;
      return {
        status: "stored",
        entry: {
          id: "selection-order",
          origin: "saved",
          storedAt: TIME,
          name: "selection-order",
          version: "1.0.0",
          text,
        },
      };
    },
  );

  assert.equal(preview.status, "ready");
  assert.equal(saved.result.status, "saved");
  assert.equal(preview.text, savedText);
  assert.deepEqual(preview.selected, [firstRef, secondRef]);
  assert.equal(JSON.parse(preview.text).items[0].name, "first-name");
});

test("server with only some tools selected omits unselected tools and matches save", async () => {
  await withTempLibrary(async (library) => {
    const q = baseQuestion();
    const preview = await previewSaveChoiceFile(q, {
      name: "partial-server-tools",
      selected: [toolSearchRef],
    });

    assert.equal(preview.status, "ready");
    assert.equal(preview.name, "partial-server-tools");
    assert.equal(preview.version, "1.0.0");
    assert.ok(preview.text !== null);

    const parsed = readBelt(preview.text, "local");
    assert.equal(parsed.ok, true);
    assert.equal(parsed.belt.items.length, 1);
    assert.equal(parsed.belt.items[0].kind, "tool");
    assert.equal(parsed.belt.items[0].url, SERVER_URL);
    assert.deepEqual(parsed.belt.items[0].tools, [
      { name: "search_doc", fingerprint: FP_2 },
    ]);

    const saved = await submitSaveQuestion(
      q,
      formValues([3], "partial-server-tools"),
      (text, origin) => library.put(text, origin),
    );
    assert.equal(saved.result.status, "saved");
    const entry = await library.get(saved.result.id);
    assert.ok(entry);
    assert.equal(preview.text, entry.text);
  });
});

test("addressless local server previews cleanly and matches explicit local save", async () => {
  await withTempLibrary(async (library) => {
    const q = baseQuestion();
    const preview = await previewSaveChoiceFile(q, {
      name: "local-only-belt",
      selected: [localToolRef],
    });

    assert.equal(preview.status, "ready");
    assert.equal(preview.name, "local-only-belt");
    assert.equal(preview.version, "1.0.0");
    assert.deepEqual(preview.problems, []);
    assert.ok(preview.text !== null);

    const parsed = readBelt(preview.text, "local");
    assert.equal(parsed.ok, true);
    assert.equal(parsed.belt.items[0].kind, "tool");
    assert.equal(parsed.belt.items[0].server, "local-notes");
    assert.equal(parsed.belt.items[0].url, undefined);
    assert.equal(parsed.belt.items[0].package, undefined);

    // Local preview must remain valid even though portable export rejects it.
    assert.equal(readBelt(preview.text, "portable").ok, false);

    const saved = await submitSaveQuestion(
      q,
      formValues([4], "local-only-belt"),
      (text, origin) => library.put(text, origin),
    );
    assert.equal(saved.result.status, "saved");
    const entry = await library.get(saved.result.id);
    assert.ok(entry);
    assert.equal(preview.text, entry.text);
  });
});

test("invalid belt name marks error on name input and keeps save form intact", async () => {
  const q = baseQuestion();
  const badName = "../bad<name>";
  const view = await saveChoiceFilePreviewView(q, {
    name: badName,
    selected: [usedSkillRef],
  });
  const html = renderPage(view);

  assert.match(html, /Local belt file preview/);
  assert.match(html, /Proposed name/);
  assert.match(html, /\.\.\/bad&lt;name&gt;/);
  assert.match(html, /Proposed version/);
  assert.match(html, /Unavailable/);
  assert.match(html, /Belt name: Invalid belt name\./);
  assert.match(
    html,
    /<input type="text" name="name"[^>]*aria-invalid="true"[^>]*aria-describedby="save-preview-errors"/,
  );
  assert.match(html, /name="choice" value="save"/);
  assert.match(html, /name="choice" value="not-now"/);
  assert.match(html, /name="choice" value="never-in-project"/);
  assert.doesNotMatch(html, /value="export"/i);

  const preview = await previewSaveChoiceFileFromValues(
    q,
    formValues([0], badName, "not-now"),
  );
  assert.equal(preview.status, "invalid");
  assert.equal(preview.text, null);
  assert.equal(preview.problems[0].target, "name");
});

test("empty selection marks error on fieldset and produces no text", async () => {
  const q = baseQuestion();
  const preview = await previewSaveChoiceFile(q, {
    name: "docs-check",
    selected: [],
  });

  assert.equal(preview.status, "invalid");
  assert.equal(preview.text, null);
  assert.equal(preview.version, null);
  assert.equal(preview.problems.length, 1);
  assert.equal(preview.problems[0].target, "selection");
  assert.equal(
    preview.problems[0].message,
    "Select at least one item to save.",
  );

  const html = renderPage(
    await saveChoiceFilePreviewView(q, {
      name: "docs-check",
      selected: [],
    }),
  );
  assert.match(
    html,
    /<fieldset aria-invalid="true" aria-describedby="save-preview-errors">/,
  );
  assert.match(html, /Selection: Select at least one item to save\./);
});

test("conflicting selected items are marked on their checkboxes", async () => {
  const refA = { kind: "skill", id: "skill:a" };
  const refB = { kind: "skill", id: "skill:b" };
  const q = buildSaveQuestion({
    candidates: [
      {
        ref: refA,
        item: {
          kind: "skill",
          name: "shared-skill",
          repo: "github.com/example/skills",
          path: "skills/shared-skill",
          commit: COMMIT_A,
        },
      },
      {
        ref: refB,
        item: {
          kind: "skill",
          name: "shared-skill",
          repo: "github.com/example/skills",
          path: "skills/shared-skill",
          commit: COMMIT_C,
        },
      },
    ],
    events: [
      { type: "use", item: refA, time: TIME, round: 1 },
      { type: "use", item: refB, time: TIME, round: 1 },
    ],
    job: "conflict test",
    takenNames: [],
  });

  const preview = await previewSaveChoiceFile(q);
  assert.equal(preview.status, "invalid");
  assert.equal(preview.text, null);
  assert.deepEqual(
    preview.problems.map((p) => ({
      target: p.target,
      selectionIndex: p.selectionIndex,
      ref: p.ref,
    })),
    [
      { target: "item", selectionIndex: 0, ref: refA },
      { target: "item", selectionIndex: 1, ref: refB },
    ],
  );

  const html = renderPage(await saveChoiceFilePreviewView(q));
  assert.match(
    html,
    /value="0" checked aria-describedby="save-item-status-0 save-preview-errors" aria-invalid="true"/,
  );
  assert.match(
    html,
    /value="1" checked aria-describedby="save-item-status-1 save-preview-errors" aria-invalid="true"/,
  );
});

test("preview is read-only and never invokes storage, opt-out, or memory callbacks", async () => {
  const q = baseQuestion();
  let storageWrites = 0;
  let optOuts = 0;
  let memoryCalls = 0;
  const hooks = {
    put() {
      storageWrites += 1;
      throw new Error("must not write");
    },
    optOut() {
      optOuts += 1;
      throw new Error("must not opt out");
    },
    remember() {
      memoryCalls += 1;
      throw new Error("must not record question memory");
    },
  };

  const preview = await previewSaveChoiceFile(q, {
    name: "read-only-preview",
    selected: [usedSkillRef, toolReadRef],
  });
  const fragmentHtml = renderPage({
    title: "Preview",
    body: [saveChoiceFilePreviewFragment(preview)],
    announcement: null,
  });

  assert.equal(storageWrites, 0);
  assert.equal(optOuts, 0);
  assert.equal(memoryCalls, 0);
  assert.doesNotMatch(fragmentHtml, /<form\b/i);
  assert.doesNotMatch(fragmentHtml, /<button\b/i);
  assert.equal(typeof hooks.put, "function");
});
