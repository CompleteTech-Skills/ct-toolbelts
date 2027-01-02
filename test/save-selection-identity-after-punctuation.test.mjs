import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import {
  answerSaveQuestion,
  buildSaveQuestion,
} from "../packages/core/src/save-question.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  saveQuestionView,
  submitSaveQuestion,
} from "../packages/picker/src/save-belt-screen.ts";

const COMMIT_DECODED = "1".repeat(40);
const COMMIT_ENCODED = "2".repeat(40);
const COMMIT_PCT = "3".repeat(40);
const FP_ALPHA_CHECK = `sha256:${"a".repeat(64)}`;
const FP_ALPHA_META = `sha256:${"b".repeat(64)}`;
const FP_BETA_CHECK = `sha256:${"c".repeat(64)}`;

const skillDecoded = {
  kind: "skill",
  name: "api-docs",
  repo: "github.com/example/docs-skills",
  path: "skills/api-plus-amp",
  commit: COMMIT_DECODED,
};
const skillEncoded = {
  kind: "skill",
  name: "api-docs",
  repo: "github.com/example/docs-skills",
  path: "skills/api-encoded",
  commit: COMMIT_ENCODED,
};
const skillPercent = {
  kind: "skill",
  name: "pct-check",
  repo: "github.com/example/pct-skills",
  path: "skills/pct-check",
  commit: COMMIT_PCT,
};
const toolAlphaDecoded = {
  kind: "tool",
  server: "alpha-tools",
  package: "npm:@example/alpha-tools@1.0.0",
  tools: [{ name: "check_links", fingerprint: FP_ALPHA_CHECK }],
};
const toolAlphaEncoded = {
  kind: "tool",
  server: "alpha-tools",
  package: "npm:@example/alpha-tools@1.0.0",
  tools: [{ name: "read_meta", fingerprint: FP_ALPHA_META }],
};
const toolBetaPercent = {
  kind: "tool",
  server: "beta-tools",
  package: "npm:@example/beta-tools@2.0.0",
  tools: [{ name: "check_links", fingerprint: FP_BETA_CHECK }],
};

// Every ID uses form-encoding punctuation (+, %, &), with literal
// encoded-looking spellings placed alongside their decoded counterparts.
const baseCandidates = [
  { ref: { kind: "skill", id: "docs+api&v1" }, item: skillDecoded },
  { ref: { kind: "skill", id: "docs%2Bapi%26v1" }, item: skillEncoded },
  { ref: { kind: "skill", id: "pct%25tag&1+2" }, item: skillPercent },
  { ref: { kind: "tool", id: "alpha+a&b" }, item: toolAlphaDecoded },
  { ref: { kind: "tool", id: "alpha%2Ba%26b" }, item: toolAlphaEncoded },
  { ref: { kind: "tool", id: "beta%251+r&d" }, item: toolBetaPercent },
];

function createMemoryEventFiles() {
  const files = new Map();
  return {
    async mkdir() {},
    async read(path) {
      return files.get(path) ?? null;
    },
    async append(path, text) {
      files.set(path, (files.get(path) ?? "") + text);
    },
    async truncate(path, byteLength) {
      const current = files.get(path) ?? "";
      files.set(
        path,
        Buffer.from(current, "utf8").subarray(0, byteLength).toString("utf8"),
      );
    },
    async withLock(_path, action) {
      return action();
    },
  };
}

async function recordEvents(root, allCandidates, usedIndexes) {
  let sequence = 0;
  const events = await openSessionEvents({
    root,
    sessionId: "punctuation-save-identity",
    files: createMemoryEventFiles(),
    now: () => new Date(Date.UTC(2026, 11, 30, 12, 0, ++sequence)),
  });
  for (const { ref } of allCandidates) {
    await events.record({ type: "load", item: ref, cause: "user" });
  }
  for (const index of usedIndexes) {
    assert.ok(
      await events.record({ type: "use", item: allCandidates[index].ref }),
    );
  }
  await events.record({ type: "round-end" });
  return events.list();
}

async function withTempDir(run) {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "save-punctuation-identity-")),
  );
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function createRecordingLibrary(root) {
  const library = openBeltLibrary({
    root,
    read: (text) => readBelt(text, "local"),
    now: () => new Date("2026-12-30T12:00:00.000Z"),
  });
  const writes = [];
  return {
    writes,
    library,
    async put(text, origin) {
      writes.push({ text, origin });
      return library.put(text, origin);
    },
  };
}

function nodeText(node) {
  if (typeof node === "string") return node;
  return node.children.map(nodeText).join("");
}

function readFormControls(view) {
  let action = null;
  let name = null;
  const checkboxes = [];
  const choices = [];

  function walk(node) {
    if (typeof node === "string") return;
    if (
      node.tag === "input" &&
      node.attrs.type === "hidden" &&
      node.attrs.name === "action"
    ) {
      action = String(node.attrs.value);
    } else if (
      node.tag === "input" &&
      node.attrs.type === "text" &&
      node.attrs.name === "name"
    ) {
      name = String(node.attrs.value);
    } else if (node.tag === "label") {
      const input = node.children.find(
        (child) =>
          typeof child !== "string" &&
          child.tag === "input" &&
          child.attrs.type === "checkbox" &&
          child.attrs.name === "selected",
      );
      if (input && typeof input !== "string") {
        checkboxes.push({
          value: String(input.attrs.value),
          checked: input.attrs.checked === true,
          label: nodeText(node),
        });
        return;
      }
    } else if (
      node.tag === "button" &&
      node.attrs.type === "submit" &&
      node.attrs.name === "choice"
    ) {
      choices.push(String(node.attrs.value));
    }
    for (const child of node.children) walk(child);
  }

  for (const node of view.body) walk(node);
  assert.ok(action !== null, "expected hidden action input");
  assert.ok(name !== null, "expected belt name input");
  return { action, name, checkboxes, choices };
}

function roundTripFormValues({ action, name, choice, selected }) {
  const params = new URLSearchParams();
  params.append("action", action);
  params.append("name", name);
  params.append("choice", choice);
  for (const value of selected) {
    params.append("selected", value);
  }
  const reparsed = new URLSearchParams(params.toString());
  const values = {};
  for (const key of new Set(reparsed.keys())) {
    values[key] = reparsed.getAll(key);
  }
  return values;
}

function escapeHtml(text) {
  return text.replace(/&/g, "&amp;");
}

test("checked defaults with punctuated IDs survive URLSearchParams round trip", async () => {
  await withTempDir(async (root) => {
    const events = await recordEvents(
      join(root, "events"),
      baseCandidates,
      [0, 4, 5],
    );
    const question = buildSaveQuestion({
      candidates: baseCandidates,
      events,
      job: "Punctuation identity check",
      takenNames: [],
    });

    assert.deepEqual(
      question.items.map(({ checked }) => checked),
      [true, false, false, false, true, true],
    );

    const view = saveQuestionView(question);
    const controls = readFormControls(view);
    assert.deepEqual(controls.choices, ["save", "not-now", "never-in-project"]);
    assert.deepEqual(
      controls.checkboxes.map(({ checked }) => checked),
      [true, false, false, false, true, true],
    );
    assert.equal(controls.checkboxes.length, baseCandidates.length);
    for (const [index, candidate] of baseCandidates.entries()) {
      assert.ok(
        controls.checkboxes[index].label.includes(
          `(${candidate.ref.kind}: ${candidate.ref.id})`,
        ),
        `expected label for ${candidate.ref.id}`,
      );
    }

    const html = renderPage(view);
    for (const candidate of baseCandidates) {
      assert.ok(
        html.includes(
          escapeHtml(`(${candidate.ref.kind}: ${candidate.ref.id})`),
        ),
        `expected escaped HTML for ${candidate.ref.id}`,
      );
    }

    const defaultSelected = controls.checkboxes
      .filter(({ checked }) => checked)
      .map(({ value }) => value);
    const values = roundTripFormValues({
      action: controls.action,
      name: controls.name,
      choice: "save",
      selected: defaultSelected,
    });

    const recorder = createRecordingLibrary(join(root, "library"));
    const submission = await submitSaveQuestion(
      question,
      values,
      (text, origin) => recorder.put(text, origin),
    );
    assert.equal(submission.result.status, "saved");
    assert.equal(recorder.writes.length, 1);

    const reopened = await recorder.library.list();
    assert.equal(reopened.unreadable.length, 0);
    assert.equal(reopened.entries.length, 1);
    const parsed = readBelt(reopened.entries[0].text, "local");
    assert.equal(parsed.ok, true);
    assert.deepEqual(parsed.belt.items, [
      skillDecoded,
      toolAlphaEncoded,
      toolBetaPercent,
    ]);
  });
});

test("reordered candidates with different used items save exact encoded-looking and decoded pins", async () => {
  await withTempDir(async (root) => {
    const reordered = [
      baseCandidates[5], // tool: beta%251+r&d
      baseCandidates[1], // skill: docs%2Bapi%26v1 (encoded-looking)
      baseCandidates[3], // tool: alpha+a&b (decoded)
      baseCandidates[2], // skill: pct%25tag&1+2
      baseCandidates[0], // skill: docs+api&v1 (decoded)
      baseCandidates[4], // tool: alpha%2Ba%26b (encoded-looking)
    ];
    const events = await recordEvents(
      join(root, "events"),
      reordered,
      [1, 2, 3],
    );
    const question = buildSaveQuestion({
      candidates: reordered,
      events,
      job: "Reordered punctuation check",
      takenNames: [],
    });

    assert.deepEqual(
      question.items.map(({ checked }) => checked),
      [false, true, true, true, false, false],
    );

    const view = saveQuestionView(question);
    const controls = readFormControls(view);
    const defaultSelected = controls.checkboxes
      .filter(({ checked }) => checked)
      .map(({ value }) => value);
    const values = roundTripFormValues({
      action: controls.action,
      name: controls.name,
      choice: "save",
      selected: defaultSelected,
    });

    const recorder = createRecordingLibrary(join(root, "library"));
    const submission = await submitSaveQuestion(
      question,
      values,
      (text, origin) => recorder.put(text, origin),
    );
    assert.equal(submission.result.status, "saved");
    assert.equal(recorder.writes.length, 1);

    const reopened = await recorder.library.list();
    assert.equal(reopened.entries.length, 1);
    const parsed = readBelt(reopened.entries[0].text, "local");
    assert.equal(parsed.ok, true);
    assert.deepEqual(parsed.belt.items, [
      skillEncoded,
      toolAlphaDecoded,
      skillPercent,
    ]);
  });
});

test("selecting decoded and encoded-looking tool refs on the same server groups tools without merging servers", async () => {
  await withTempDir(async (root) => {
    const events = await recordEvents(join(root, "events"), baseCandidates, []);
    const question = buildSaveQuestion({
      candidates: baseCandidates,
      events,
      job: "Tool grouping punctuation",
      takenNames: [],
    });

    const view = saveQuestionView(question);
    const controls = readFormControls(view);
    const targetIds = new Set(["alpha+a&b", "alpha%2Ba%26b", "beta%251+r&d"]);
    const selected = controls.checkboxes
      .filter(({ label }) =>
        [...targetIds].some((id) => label.includes(`(tool: ${id})`)),
      )
      .map(({ value }) => value);
    assert.equal(selected.length, 3);

    const values = roundTripFormValues({
      action: controls.action,
      name: controls.name,
      choice: "save",
      selected,
    });

    const recorder = createRecordingLibrary(join(root, "library"));
    const submission = await submitSaveQuestion(
      question,
      values,
      (text, origin) => recorder.put(text, origin),
    );
    assert.equal(submission.result.status, "saved");
    assert.equal(recorder.writes.length, 1);

    const reopened = await recorder.library.list();
    assert.equal(reopened.entries.length, 1);
    const parsed = readBelt(reopened.entries[0].text, "local");
    assert.equal(parsed.ok, true);
    assert.deepEqual(parsed.belt.items, [
      {
        kind: "tool",
        server: "alpha-tools",
        package: "npm:@example/alpha-tools@1.0.0",
        tools: [
          { name: "check_links", fingerprint: FP_ALPHA_CHECK },
          { name: "read_meta", fingerprint: FP_ALPHA_META },
        ],
      },
      toolBetaPercent,
    ]);
  });
});

test("direct answerSaveQuestion and URLSearchParams keep encoded-looking and decoded IDs distinct", async () => {
  await withTempDir(async (root) => {
    const events = await recordEvents(
      join(root, "events"),
      baseCandidates,
      [0],
    );
    const question = buildSaveQuestion({
      candidates: baseCandidates,
      events,
      job: "Direct ref identity",
      takenNames: [],
    });

    const params = new URLSearchParams();
    params.append("id", "docs+api&v1");
    params.append("id", "docs%2Bapi%26v1");
    const reparsed = new URLSearchParams(params.toString());
    const [decodedId, encodedId] = reparsed.getAll("id");
    assert.equal(decodedId, "docs+api&v1");
    assert.equal(encodedId, "docs%2Bapi%26v1");
    assert.notEqual(decodedId, encodedId);

    const recorder = createRecordingLibrary(join(root, "library"));
    const result = await answerSaveQuestion(
      question,
      {
        choice: "save",
        name: "encoded-only",
        selected: [{ kind: "skill", id: encodedId }],
      },
      (text, origin) => recorder.put(text, origin),
    );
    assert.equal(result.status, "saved");
    assert.equal(recorder.writes.length, 1);

    const parsed = readBelt(recorder.writes[0].text, "local");
    assert.equal(parsed.ok, true);
    assert.deepEqual(parsed.belt.items, [skillEncoded]);
  });
});

test("not-now and empty selection after form round trip perform no write", async () => {
  await withTempDir(async (root) => {
    const events = await recordEvents(
      join(root, "events"),
      baseCandidates,
      [0, 1, 2, 3, 4, 5],
    );
    const question = buildSaveQuestion({
      candidates: baseCandidates,
      events,
      job: "No write punctuation",
      takenNames: [],
    });

    const view = saveQuestionView(question);
    const controls = readFormControls(view);
    const allValues = controls.checkboxes.map(({ value }) => value);
    const recorder = createRecordingLibrary(join(root, "library"));

    const notNowValues = roundTripFormValues({
      action: controls.action,
      name: controls.name,
      choice: "not-now",
      selected: allValues,
    });
    const declined = await submitSaveQuestion(
      question,
      notNowValues,
      (text, origin) => recorder.put(text, origin),
    );
    assert.deepEqual(declined.result, { status: "not-saved" });

    const emptyValues = roundTripFormValues({
      action: controls.action,
      name: controls.name,
      choice: "save",
      selected: [],
    });
    const empty = await submitSaveQuestion(
      question,
      emptyValues,
      (text, origin) => recorder.put(text, origin),
    );
    assert.equal(empty.result.status, "invalid");

    assert.equal(recorder.writes.length, 0);
    assert.equal((await recorder.library.list()).entries.length, 0);
  });
});
