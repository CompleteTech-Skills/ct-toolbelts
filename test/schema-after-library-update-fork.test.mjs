import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import {
  answerBeltUpdate,
  offerBeltUpdate,
} from "../packages/core/src/belt-update-offer.ts";

const schema = JSON.parse(
  await readFile(
    new URL("../packages/core/src/belt.schema.json", import.meta.url),
    "utf8",
  ),
);

const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);
const validateLocal = ajv.compile(schema);
const validatePortable = ajv.compile({
  $ref: `${schema.$id}#/$defs/portableBelt`,
});

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;
const SERVER_PKG = "npm:@example-org/site-tools@1.2.3";

function skill(name, path, commit = COMMIT_A, foundOn) {
  return {
    kind: "skill",
    name,
    repo: "github.com/example-org/sample-skills",
    path,
    commit,
    ...(foundOn === undefined ? {} : { found_on: [...foundOn] }),
  };
}

function portableBelt() {
  return {
    format_version: 1,
    name: "sample-belt",
    version: "1.2.3",
    description: "Check a small website before release.",
    license: "CC-BY-4.0",
    tasks: ["check a website"],
    category: "testing-and-quality",
    items: [
      skill("site-check", "skills/site-check", COMMIT_A),
      {
        kind: "tool",
        server: "site-tools",
        package: SERVER_PKG,
        tools: [{ name: "check_links", fingerprint: FP_1 }],
      },
    ],
  };
}

function localOnlyBelt() {
  return {
    format_version: 1,
    name: "local-sample-belt",
    version: "1.2.3",
    description: "Check a small website with a local server.",
    license: "CC-BY-4.0",
    tasks: ["check a website"],
    category: "testing-and-quality",
    items: [
      skill("site-check", "skills/site-check", COMMIT_A),
      {
        kind: "tool",
        server: "site-tools",
        tools: [{ name: "check_links", fingerprint: FP_1 }],
      },
    ],
  };
}

function gainedItems(includePackage) {
  return [
    {
      kind: "tool",
      server: "site-tools",
      ...(includePackage ? { package: SERVER_PKG } : {}),
      tools: [{ name: "check_headers", fingerprint: FP_2 }],
    },
    skill("link-audit", "skills/link-audit", COMMIT_B, [
      "skills.sh",
      "agentskill.sh",
    ]),
  ];
}

function readForLibrary(text, origin) {
  return readBelt(text, origin === "imported" ? "portable" : "local");
}

async function openTempLibrary(t, label) {
  const dir = await mkdtemp(
    join(tmpdir(), `schema-after-library-update-fork-${label}-`),
  );
  const root = await realpath(dir);
  t.after(() => rm(root, { recursive: true, force: true }));
  const libraryRoot = join(root, "library");
  let tick = 0;
  return () =>
    openBeltLibrary({
      root: libraryRoot,
      read: readForLibrary,
      now: () => new Date(Date.UTC(2026, 11, 30, 12, 0, tick++)),
    });
}

function assertValid(validate, doc, label) {
  assert.equal(
    validate(doc),
    true,
    `${label}: ${JSON.stringify(validate.errors)}`,
  );
}

function assertMissingRequired(
  validate,
  doc,
  instancePath,
  missingProperty,
  label,
) {
  assert.equal(validate(doc), false, `${label}: expected validation failure`);
  assert.ok(
    validate.errors?.some(
      (error) =>
        error.instancePath === instancePath &&
        error.keyword === "required" &&
        error.params.missingProperty === missingProperty,
    ),
    `${label}: expected required error for ${missingProperty} at ${instancePath}, got ${JSON.stringify(validate.errors)}`,
  );
}

test("imported mixed belt update validates under local and portable schemas after reopening", async (t) => {
  const openLibrary = await openTempLibrary(t, "portable-update");
  const library = openLibrary();

  const initialBelt = portableBelt();
  const initialText = JSON.stringify(initialBelt, null, 2);
  const stored = await library.put(initialText, "imported");
  assert.equal(stored.status, "stored");

  const offer = offerBeltUpdate(stored.entry, initialBelt, gainedItems(true));
  assert.ok(offer);
  assert.deepEqual(offer.conflicts, []);
  assert.deepEqual(offer.gained, ["site-tools/check_headers", "link-audit"]);

  const updated = await answerBeltUpdate({
    offer,
    belt: initialBelt,
    answer: { choice: "update" },
    library,
  });
  assert.equal(updated.status, "updated");

  const reopenedLibrary = openLibrary();
  const reopened = await reopenedLibrary.get(updated.entry.id);
  assert.ok(reopened);
  assert.equal(reopened.id, stored.entry.id);
  assert.equal(reopened.origin, "imported");
  assert.equal(reopened.name, initialBelt.name);
  assert.equal(reopened.version, "1.3.0");

  const doc = JSON.parse(reopened.text);
  assertValid(validateLocal, doc, "local updated portable belt");
  assertValid(validatePortable, doc, "portable updated portable belt");
  assert.deepEqual(doc.items[1].tools, [
    { name: "check_links", fingerprint: FP_1 },
    { name: "check_headers", fingerprint: FP_2 },
  ]);
  assert.deepEqual(doc.items[2].found_on, ["skills.sh", "agentskill.sh"]);

  const broken = structuredClone(doc);
  delete broken.items[1].tools[1].fingerprint;
  assertMissingRequired(
    validateLocal,
    broken,
    "/items/1/tools/1",
    "fingerprint",
    "local missing tool fingerprint",
  );
  assertMissingRequired(
    validatePortable,
    broken,
    "/items/1/tools/1",
    "fingerprint",
    "portable missing tool fingerprint",
  );
});

test("imported mixed belt save-as-new preserves original and validates under both schemas after reopening", async (t) => {
  const openLibrary = await openTempLibrary(t, "portable-fork");
  const library = openLibrary();

  const initialBelt = portableBelt();
  const initialText = JSON.stringify(initialBelt, null, 2);
  const stored = await library.put(initialText, "imported");
  assert.equal(stored.status, "stored");

  const offer = offerBeltUpdate(stored.entry, initialBelt, gainedItems(true));
  assert.ok(offer);

  const saved = await answerBeltUpdate({
    offer,
    belt: initialBelt,
    answer: { choice: "save-as-new", name: "sample-belt-fork" },
    library,
  });
  assert.equal(saved.status, "saved");
  assert.notEqual(saved.entry.id, stored.entry.id);

  const reopenedLibrary = openLibrary();
  const originalAfter = await reopenedLibrary.get(stored.entry.id);
  assert.ok(originalAfter);
  assert.equal(originalAfter.text, initialText);
  assert.equal(originalAfter.origin, "imported");
  assert.equal(originalAfter.name, initialBelt.name);
  assert.equal(originalAfter.version, "1.2.3");
  const originalDoc = JSON.parse(originalAfter.text);
  assertValid(validateLocal, originalDoc, "local preserved original");
  assertValid(validatePortable, originalDoc, "portable preserved original");

  const forked = await reopenedLibrary.get(saved.entry.id);
  assert.ok(forked);
  assert.equal(forked.origin, "saved");
  assert.equal(forked.name, "sample-belt-fork");
  assert.equal(forked.version, "1.0.0");

  const forkDoc = JSON.parse(forked.text);
  assertValid(validateLocal, forkDoc, "local forked portable belt");
  assertValid(validatePortable, forkDoc, "portable forked portable belt");
  assert.deepEqual(forkDoc.items[1].tools, [
    { name: "check_links", fingerprint: FP_1 },
    { name: "check_headers", fingerprint: FP_2 },
  ]);
  assert.deepEqual(forkDoc.items[2].found_on, ["skills.sh", "agentskill.sh"]);

  const broken = structuredClone(forkDoc);
  delete broken.items[2].commit;
  assertMissingRequired(
    validateLocal,
    broken,
    "/items/2",
    "commit",
    "local missing skill commit",
  );
  assertMissingRequired(
    validatePortable,
    broken,
    "/items/2",
    "commit",
    "portable missing skill commit",
  );
});

test("local-only server variant passes local schema and fails portable schema on update and save-as-new", async (t) => {
  for (const choice of ["update", "save-as-new"]) {
    await t.test(choice, async (st) => {
      const openLibrary = await openTempLibrary(st, `local-only-${choice}`);
      const library = openLibrary();

      const initialBelt = localOnlyBelt();
      const initialText = JSON.stringify(initialBelt, null, 2);
      const stored = await library.put(initialText, "saved");
      assert.equal(stored.status, "stored");

      const offer = offerBeltUpdate(
        stored.entry,
        initialBelt,
        gainedItems(false),
      );
      assert.ok(offer);
      assert.deepEqual(offer.conflicts, []);
      assert.deepEqual(offer.gained, [
        "site-tools/check_headers",
        "link-audit",
      ]);

      const answer =
        choice === "update"
          ? { choice: "update" }
          : { choice: "save-as-new", name: "local-sample-belt-fork" };
      const result = await answerBeltUpdate({
        offer,
        belt: initialBelt,
        answer,
        library,
      });
      assert.equal(result.status, choice === "update" ? "updated" : "saved");

      const reopenedLibrary = openLibrary();
      const output = await reopenedLibrary.get(result.entry.id);
      assert.ok(output);
      assert.equal(output.origin, "saved");
      assert.equal(output.version, choice === "update" ? "1.3.0" : "1.0.0");

      if (choice === "save-as-new") {
        assert.notEqual(output.id, stored.entry.id);
        const originalAfter = await reopenedLibrary.get(stored.entry.id);
        assert.ok(originalAfter);
        assert.equal(originalAfter.text, initialText);
        assert.equal(originalAfter.version, "1.2.3");
      }

      const doc = JSON.parse(output.text);
      assertValid(validateLocal, doc, `local ${choice} local-only belt`);
      assert.equal(
        validatePortable(doc),
        false,
        `portable ${choice} should reject local-only server`,
      );
      assert.ok(
        validatePortable.errors?.some(
          (error) => error.instancePath === "/items/1",
        ),
        `expected portable error at /items/1, got ${JSON.stringify(validatePortable.errors)}`,
      );

      const broken = structuredClone(doc);
      delete broken.items[1].tools[0].fingerprint;
      assertMissingRequired(
        validateLocal,
        broken,
        "/items/1/tools/0",
        "fingerprint",
        `local ${choice} missing tool fingerprint`,
      );
    });
  }
});
