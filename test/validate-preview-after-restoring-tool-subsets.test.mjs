import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import { SAVE_QUESTION_ACTION } from "../packages/picker/src/save-belt-screen.ts";
import { previewSaveChoiceFileFromValues } from "../packages/picker/src/save-choice-file-preview.ts";

const TIME = "2026-12-30T12:00:00.000Z";
const COMMIT_SKILL = "a1".repeat(20);
const FP_LINKS = `sha256:${"1".repeat(64)}`;
const FP_IMAGES = `sha256:${"2".repeat(64)}`;
const FP_NOTES_LIST = `sha256:${"3".repeat(64)}`;
const FP_NOTES_READ = `sha256:${"4".repeat(64)}`;
const FP_CONFLICT = `sha256:${"5".repeat(64)}`;
const PINNED_PACKAGE = "npm:@example-org/site-tools@1.2.3";

const schema = JSON.parse(
  await readFile(
    new URL("../packages/core/src/belt.schema.json", import.meta.url),
    "utf8",
  ),
);
const docs = await readFile(
  new URL("../docs/belt-format.md", import.meta.url),
  "utf8",
);
const validationExample = docs.match(
  /```js belt-validation\r?\n([\s\S]*?)\r?\n```/,
)?.[1];
assert.ok(
  validationExample,
  "reference page contains the mandatory validation step",
);
const { validateBelt } = await import(
  `data:text/javascript,${encodeURIComponent(validationExample)}`
);

const ajv = new Ajv2020({ strict: true });
addFormats(ajv);
const validateLocalSchema = ajv.compile(schema);
const validatePortableSchema = ajv.compile({
  $ref: `${schema.$id}#/$defs/portableBelt`,
});
const validateLocal = (belt) => validateBelt(belt, validateLocalSchema);
const validatePortable = (belt) => validateBelt(belt, validatePortableSchema);

const skillRef = { kind: "skill", id: "skill:site-review" };
const linksRef = { kind: "tool", id: "tool:site-tools/check_links" };
const imagesRef = { kind: "tool", id: "tool:site-tools/check_images" };
const listNotesRef = { kind: "tool", id: "tool:local-helper/list_notes" };
const readNoteRef = { kind: "tool", id: "tool:local-helper/read_note" };

function buildMixedQuestion() {
  return buildSaveQuestion({
    candidates: [
      {
        ref: skillRef,
        item: {
          kind: "skill",
          name: "site-review",
          repo: "github.com/example-org/sample-skills",
          path: "skills/site-review",
          commit: COMMIT_SKILL,
        },
      },
      {
        ref: linksRef,
        item: {
          kind: "tool",
          server: "site-tools",
          package: PINNED_PACKAGE,
          tools: [{ name: "check_links", fingerprint: FP_LINKS }],
        },
      },
      {
        ref: imagesRef,
        item: {
          kind: "tool",
          server: "site-tools",
          package: PINNED_PACKAGE,
          tools: [{ name: "check_images", fingerprint: FP_IMAGES }],
        },
      },
      {
        ref: listNotesRef,
        item: {
          kind: "tool",
          server: "local-helper",
          tools: [{ name: "list_notes", fingerprint: FP_NOTES_LIST }],
        },
      },
      {
        ref: readNoteRef,
        item: {
          kind: "tool",
          server: "local-helper",
          tools: [{ name: "read_note", fingerprint: FP_NOTES_READ }],
        },
      },
    ],
    events: [
      { type: "use", item: skillRef, time: TIME, round: 1 },
      { type: "use", item: linksRef, time: TIME, round: 1 },
      { type: "load", item: imagesRef, time: TIME, round: 1, cause: "user" },
      { type: "use", item: listNotesRef, time: TIME, round: 1 },
      { type: "load", item: readNoteRef, time: TIME, round: 1, cause: "user" },
    ],
    job: "site review subset",
    takenNames: [],
  });
}

function formValues(selectedIndexes, name = "site-review-subset") {
  return {
    action: [SAVE_QUESTION_ACTION],
    choice: ["save"],
    name: [name],
    selected: selectedIndexes.map((index) => String(index)),
  };
}

function parseReadyDocument(preview) {
  assert.equal(preview.status, "ready");
  assert.equal(preview.version, "1.0.0");
  assert.deepEqual(preview.problems, []);
  assert.equal(typeof preview.text, "string");
  return JSON.parse(preview.text);
}

function assertPortableOriginFailureAt(instancePath) {
  const errors = validatePortableSchema.errors ?? [];
  assert.ok(errors.length > 0, "portable schema should report errors");
  assert.ok(
    errors.some(
      (error) =>
        error.instancePath === instancePath && error.keyword === "anyOf",
    ),
    `expected anyOf error at ${instancePath}, got ${JSON.stringify(errors)}`,
  );
  assert.ok(
    errors.every(
      (error) =>
        error.instancePath === instancePath || error.instancePath === "",
    ),
    `unexpected schema error locations: ${JSON.stringify(errors)}`,
  );
}

test("strict mode rejects unknown keywords on compiled belt schemas", () => {
  const invalid = structuredClone(schema);
  delete invalid.$id;
  const path = invalid.$defs.skill.properties.path;
  path.patttern = path.pattern;
  delete path.pattern;
  assert.throws(() => ajv.compile(invalid), /unknown keyword: "patttern"/);
});

test("preview validates locally when keeping tools from both servers but fails portable schema at the addressless server", async () => {
  const q = buildMixedQuestion();

  const fullPreview = await previewSaveChoiceFileFromValues(
    q,
    formValues([0, 1, 2, 3, 4]),
  );
  const fullDoc = parseReadyDocument(fullPreview);

  assert.equal(validateLocal(fullDoc), true);
  assert.equal(validatePortable(fullDoc), false);
  assertPortableOriginFailureAt("/items/2");
  assert.equal(fullDoc.items.length, 3);
  assert.equal(fullDoc.items[0].kind, "skill");
  assert.equal(fullDoc.items[0].name, "site-review");
  assert.deepEqual(fullDoc.items[1], {
    kind: "tool",
    server: "site-tools",
    package: PINNED_PACKAGE,
    tools: [
      { name: "check_links", fingerprint: FP_LINKS },
      { name: "check_images", fingerprint: FP_IMAGES },
    ],
  });
  assert.deepEqual(fullDoc.items[2], {
    kind: "tool",
    server: "local-helper",
    tools: [
      { name: "list_notes", fingerprint: FP_NOTES_LIST },
      { name: "read_note", fingerprint: FP_NOTES_READ },
    ],
  });

  // Dropping one tool from each server still keeps local-helper and stays non-portable.
  const trimmedPreview = await previewSaveChoiceFileFromValues(
    q,
    formValues([0, 1, 3]),
  );
  const trimmedDoc = parseReadyDocument(trimmedPreview);

  assert.equal(validateLocal(trimmedDoc), true);
  assert.equal(validatePortable(trimmedDoc), false);
  assertPortableOriginFailureAt("/items/2");
  assert.deepEqual(trimmedDoc.items[1].tools, [
    { name: "check_links", fingerprint: FP_LINKS },
  ]);
  assert.deepEqual(trimmedDoc.items[2].tools, [
    { name: "list_notes", fingerprint: FP_NOTES_LIST },
  ]);
});

test("removing the final local-only tool removes its server and makes the preview portable", async () => {
  const q = buildMixedQuestion();

  const preview = await previewSaveChoiceFileFromValues(q, formValues([0, 1]));
  const doc = parseReadyDocument(preview);

  assert.equal(validateLocal(doc), true);
  assert.equal(validatePortable(doc), true);
  assert.equal(validatePortableSchema.errors, null);
  assert.equal(doc.items.length, 2);
  assert.deepEqual(
    doc.items.map((item) => (item.kind === "skill" ? item.name : item.server)),
    ["site-review", "site-tools"],
  );
  assert.equal(doc.items[1].package, PINNED_PACKAGE);
  assert.deepEqual(doc.items[1].tools, [
    { name: "check_links", fingerprint: FP_LINKS },
  ]);
});

test("restoring a single sibling restores its exact fingerprint and affected schema location", async () => {
  const q = buildMixedQuestion();

  // Restore only the previously unselected sibling from the addressless server.
  const restoredLocalPreview = await previewSaveChoiceFileFromValues(
    q,
    formValues([0, 1, 4]),
  );
  const restoredLocalDoc = parseReadyDocument(restoredLocalPreview);

  assert.equal(validateLocal(restoredLocalDoc), true);
  assert.equal(validatePortable(restoredLocalDoc), false);
  assertPortableOriginFailureAt("/items/2");
  assert.equal(restoredLocalDoc.items.length, 3);
  assert.deepEqual(restoredLocalDoc.items[2], {
    kind: "tool",
    server: "local-helper",
    tools: [{ name: "read_note", fingerprint: FP_NOTES_READ }],
  });

  // Restore only the previously unselected sibling on the pinned server (without local-helper).
  const restoredPinnedPreview = await previewSaveChoiceFileFromValues(
    q,
    formValues([0, 2]),
  );
  const restoredPinnedDoc = parseReadyDocument(restoredPinnedPreview);

  assert.equal(validateLocal(restoredPinnedDoc), true);
  assert.equal(validatePortable(restoredPinnedDoc), true);
  assert.equal(validatePortableSchema.errors, null);
  assert.equal(restoredPinnedDoc.items.length, 2);
  assert.deepEqual(restoredPinnedDoc.items[1], {
    kind: "tool",
    server: "site-tools",
    package: PINNED_PACKAGE,
    tools: [{ name: "check_images", fingerprint: FP_IMAGES }],
  });
});

test("invalid selections produce no document", async () => {
  const q = buildMixedQuestion();

  // Empty selection.
  const empty = await previewSaveChoiceFileFromValues(q, formValues([]));
  assert.equal(empty.status, "invalid");
  assert.equal(empty.text, null);
  assert.equal(empty.version, null);
  assert.equal(empty.problems.length, 1);
  assert.equal(empty.problems[0].target, "selection");
  assert.equal(empty.problems[0].field, "selected");
  assert.equal(empty.problems[0].message, "Select at least one item to save.");

  // Out-of-range selection index.
  const unknownIndex = await previewSaveChoiceFileFromValues(
    q,
    formValues([99]),
  );
  assert.equal(unknownIndex.status, "invalid");
  assert.equal(unknownIndex.text, null);
  assert.equal(unknownIndex.version, null);
  assert.equal(unknownIndex.problems.length, 1);
  assert.equal(unknownIndex.problems[0].target, "selection");
  assert.equal(unknownIndex.problems[0].field, "selected");

  // Invalid belt name with otherwise valid tool selection.
  const badName = await previewSaveChoiceFileFromValues(
    q,
    formValues([0, 1], "../invalid-belt"),
  );
  assert.equal(badName.status, "invalid");
  assert.equal(badName.text, null);
  assert.equal(badName.version, null);
  assert.equal(badName.problems.length, 1);
  assert.equal(badName.problems[0].target, "name");
  assert.equal(badName.problems[0].field, "name");
  assert.equal(badName.problems[0].message, "Invalid belt name.");

  // Conflicting fingerprints for the same server and tool name.
  const conflictRefA = { kind: "tool", id: "tool:local-helper/list_notes@a" };
  const conflictRefB = { kind: "tool", id: "tool:local-helper/list_notes@b" };
  const conflictQuestion = buildSaveQuestion({
    candidates: [
      {
        ref: conflictRefA,
        item: {
          kind: "tool",
          server: "local-helper",
          tools: [{ name: "list_notes", fingerprint: FP_NOTES_LIST }],
        },
      },
      {
        ref: conflictRefB,
        item: {
          kind: "tool",
          server: "local-helper",
          tools: [{ name: "list_notes", fingerprint: FP_CONFLICT }],
        },
      },
    ],
    events: [
      { type: "use", item: conflictRefA, time: TIME, round: 1 },
      { type: "use", item: conflictRefB, time: TIME, round: 1 },
    ],
    job: "conflict subset",
    takenNames: [],
  });
  const conflict = await previewSaveChoiceFileFromValues(
    conflictQuestion,
    formValues([0, 1], "conflict-subset"),
  );
  assert.equal(conflict.status, "invalid");
  assert.equal(conflict.text, null);
  assert.equal(conflict.version, null);
  assert.deepEqual(
    conflict.problems.map((problem) => ({
      target: problem.target,
      selectionIndex: problem.selectionIndex,
      ref: problem.ref,
    })),
    [
      { target: "item", selectionIndex: 0, ref: conflictRefA },
      { target: "item", selectionIndex: 1, ref: conflictRefB },
    ],
  );
});
