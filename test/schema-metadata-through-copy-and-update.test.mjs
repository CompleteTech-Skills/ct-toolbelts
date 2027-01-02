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
const docs = await readFile(
  new URL("../docs/belt-format.md", import.meta.url),
  "utf8",
);
const validationExample = docs.match(
  /```js belt-validation\r?\n([\s\S]*?)\r?\n```/,
)?.[1];
assert.ok(
  validationExample,
  "docs/belt-format.md contains the mandatory URL validation helper",
);
const { validateBelt } = await import(
  `data:text/javascript,${encodeURIComponent(validationExample)}`
);

const ajv = new Ajv2020({ strict: true, allErrors: true });
addFormats(ajv);
const validateLocalSchema = ajv.compile(schema);
const validatePortableSchema = ajv.compile({
  $ref: `${schema.$id}#/$defs/portableBelt`,
});

const validateLocal = (belt) => validateBelt(belt, validateLocalSchema);
const validatePortable = (belt) => validateBelt(belt, validatePortableSchema);

const COMMIT = "a".repeat(40);
const SUPPLEMENTARY = "\u{10400}";
const BASE_FIXTURE = Object.freeze({
  format_version: 1,
  name: "metadata-mixed-belt",
  version: "1.2.0",
  description: "Verify release links.\nConfirm tool definitions.",
  license: "CC-BY-4.0",
  tasks: ["verify release links", "confirm tool definitions"],
  category: "testing-and-quality",
  items: [
    {
      kind: "skill",
      name: "site-check",
      repo: "github.com/example-org/sample-skills",
      path: "skills/site-check",
      commit: COMMIT,
    },
    {
      kind: "tool",
      server: "site-tools",
      package: "npm:@example-org/site-tools@1.2.3",
      tools: [
        {
          name: "check_links",
          fingerprint: `sha256:${"b".repeat(64)}`,
        },
      ],
    },
  ],
});

const GAINED_TOOL = {
  kind: "tool",
  server: "report-tools",
  url: "https://mcp.example.org/report-tools",
  tools: [
    {
      name: "format_report",
      fingerprint: `sha256:${"c".repeat(64)}`,
    },
  ],
};

function openLibrary(root) {
  return openBeltLibrary({
    root,
    read: (text, origin) =>
      readBelt(text, origin === "imported" ? "portable" : "local"),
    now: () => new Date("2026-12-30T12:00:00.000Z"),
  });
}

function assertMatchesError(
  validator,
  value,
  expectedPath,
  expectedKeyword,
  label,
) {
  assert.equal(validator(value), false, label);
  const errors = validator.errors ?? [];
  assert.ok(
    errors.some(
      (error) =>
        error.instancePath === expectedPath &&
        error.keyword === expectedKeyword,
    ),
    `${label}: expected ${expectedKeyword} at ${expectedPath}, got ${JSON.stringify(errors)}`,
  );
}

async function createUpdateAndSaveOutputs(t, fixture = BASE_FIXTURE) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "schema-metadata-copy-update-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const fixtureSnapshot = structuredClone(fixture);
  const library = openLibrary(root);

  const initialText = JSON.stringify(fixture, null, 2);
  const initial = await library.put(initialText, "imported");
  assert.equal(initial.status, "stored");
  if (initial.status !== "stored") {
    throw new Error("Expected initial belt to be stored");
  }

  const parsedInitial = readBelt(initial.entry.text, "portable");
  assert.equal(parsedInitial.ok, true);
  if (!parsedInitial.ok) {
    throw new Error("Expected initial belt to read cleanly");
  }

  const offerForSave = offerBeltUpdate(initial.entry, parsedInitial.belt, [
    GAINED_TOOL,
  ]);
  assert.ok(offerForSave);
  assert.ok(offerForSave.choices.includes("update"));
  assert.ok(offerForSave.choices.includes("save-as-new"));

  const savedResult = await answerBeltUpdate({
    offer: offerForSave,
    belt: parsedInitial.belt,
    answer: { choice: "save-as-new", name: "metadata-mixed-belt-copy" },
    library,
  });
  assert.equal(savedResult.status, "saved");
  if (savedResult.status !== "saved") {
    throw new Error("Expected save-as-new branch to succeed");
  }

  const afterSaveOriginal = await library.get(initial.entry.id);
  assert.ok(afterSaveOriginal);
  assert.equal(afterSaveOriginal.text, initialText);
  assert.equal(afterSaveOriginal.origin, "imported");

  const offerForUpdate = offerBeltUpdate(initial.entry, parsedInitial.belt, [
    GAINED_TOOL,
  ]);
  assert.ok(offerForUpdate);
  const updatedResult = await answerBeltUpdate({
    offer: offerForUpdate,
    belt: parsedInitial.belt,
    answer: { choice: "update" },
    library,
  });
  assert.equal(updatedResult.status, "updated");
  if (updatedResult.status !== "updated") {
    throw new Error("Expected update branch to succeed");
  }

  const savedEntry = await library.get(savedResult.entry.id);
  const updatedEntry = await library.get(updatedResult.entry.id);
  assert.ok(savedEntry);
  assert.ok(updatedEntry);

  assert.deepEqual(fixture, fixtureSnapshot);

  return {
    savedEntry,
    updatedEntry,
    savedDoc: JSON.parse(savedEntry.text),
    updatedDoc: JSON.parse(updatedEntry.text),
    fixtureSnapshot,
  };
}

test("strict validator accepts metadata carried through both update and save-as-new outputs", async (t) => {
  const { savedEntry, updatedEntry, savedDoc, updatedDoc, fixtureSnapshot } =
    await createUpdateAndSaveOutputs(t);

  assert.equal(updatedEntry.origin, "imported");
  assert.equal(savedEntry.origin, "saved");
  assert.equal(updatedDoc.name, fixtureSnapshot.name);
  assert.equal(updatedDoc.version, "1.3.0");
  assert.equal(savedDoc.name, "metadata-mixed-belt-copy");
  assert.equal(savedDoc.version, "1.0.0");

  for (const [label, doc] of [
    ["updated", updatedDoc],
    ["save-as-new", savedDoc],
  ]) {
    assert.equal(
      doc.description,
      fixtureSnapshot.description,
      `${label} description`,
    );
    assert.equal(doc.license, fixtureSnapshot.license, `${label} license`);
    assert.deepEqual(doc.tasks, fixtureSnapshot.tasks, `${label} tasks`);
    assert.equal(doc.category, fixtureSnapshot.category, `${label} category`);
    assert.deepEqual(
      doc.items,
      [...fixtureSnapshot.items, GAINED_TOOL],
      `${label} items`,
    );
    assert.equal(validateLocal(doc), true, `${label} validates as local`);
    assert.equal(validatePortable(doc), true, `${label} validates as portable`);
  }

  assert.deepEqual(BASE_FIXTURE, fixtureSnapshot);
});

test("enforces Unicode code point length boundaries independently for license and description", () => {
  const base = structuredClone(BASE_FIXTURE);
  const baseSnapshot = structuredClone(base);

  const licenseCases = [
    { value: SUPPLEMENTARY, valid: true, note: "license 1 supplementary char" },
    {
      value: SUPPLEMENTARY.repeat(128),
      valid: true,
      note: "license 128 supplementary chars (256 UTF-16 units)",
    },
    { value: "", valid: false, keyword: "minLength", note: "empty license" },
    {
      value: SUPPLEMENTARY.repeat(129),
      valid: false,
      keyword: "maxLength",
      note: "license 129 supplementary chars",
    },
  ];

  for (const entry of licenseCases) {
    assert.equal(
      [...entry.value].length,
      entry.valid
        ? [...entry.value].length
        : entry.keyword === "minLength"
          ? 0
          : 129,
    );
    const candidate = structuredClone(base);
    candidate.license = entry.value;
    assert.equal(candidate.description, base.description);

    if (entry.valid) {
      assert.equal(validateLocal(candidate), true, `local: ${entry.note}`);
      assert.equal(
        validatePortable(candidate),
        true,
        `portable: ${entry.note}`,
      );
    } else {
      assertMatchesError(
        validateLocalSchema,
        candidate,
        "/license",
        entry.keyword,
        `local: ${entry.note}`,
      );
      assertMatchesError(
        validatePortableSchema,
        candidate,
        "/license",
        entry.keyword,
        `portable: ${entry.note}`,
      );
    }
  }

  const multiline500 = `line1\n${SUPPLEMENTARY.repeat(494)}`;
  const multiline501 = `line1\n${SUPPLEMENTARY.repeat(495)}`;
  assert.equal([...multiline500].length, 500);
  assert.equal([...multiline501].length, 501);
  assert.ok(multiline500.length > 500);

  const descriptionCases = [
    {
      value: SUPPLEMENTARY,
      valid: true,
      note: "description 1 supplementary char",
    },
    {
      value: SUPPLEMENTARY.repeat(500),
      valid: true,
      note: "description 500 supplementary chars (1000 UTF-16 units)",
    },
    {
      value: multiline500,
      valid: true,
      note: "multiline description 500 code points with supplementary chars",
    },
    {
      value: "",
      valid: false,
      keyword: "minLength",
      note: "empty description",
    },
    {
      value: SUPPLEMENTARY.repeat(501),
      valid: false,
      keyword: "maxLength",
      note: "description 501 supplementary chars",
    },
    {
      value: multiline501,
      valid: false,
      keyword: "maxLength",
      note: "multiline description 501 code points with supplementary chars",
    },
  ];

  for (const entry of descriptionCases) {
    const candidate = structuredClone(base);
    candidate.description = entry.value;
    assert.equal(candidate.license, base.license);

    if (entry.valid) {
      assert.equal(validateLocal(candidate), true, `local: ${entry.note}`);
      assert.equal(
        validatePortable(candidate),
        true,
        `portable: ${entry.note}`,
      );
    } else {
      assertMatchesError(
        validateLocalSchema,
        candidate,
        "/description",
        entry.keyword,
        `local: ${entry.note}`,
      );
      assertMatchesError(
        validatePortableSchema,
        candidate,
        "/description",
        entry.keyword,
        `portable: ${entry.note}`,
      );
    }
  }

  assert.deepEqual(base, baseSnapshot);
});

test("update and save-as-new preserve supplementary multiline metadata at exact boundaries", async (t) => {
  const maxFixture = {
    ...structuredClone(BASE_FIXTURE),
    license: SUPPLEMENTARY.repeat(128),
    description: `first line\n${SUPPLEMENTARY.repeat(489)}`,
  };
  assert.equal([...maxFixture.license].length, 128);
  assert.equal([...maxFixture.description].length, 500);

  const { savedDoc, updatedDoc } = await createUpdateAndSaveOutputs(
    t,
    maxFixture,
  );

  for (const [label, doc] of [
    ["updated", updatedDoc],
    ["save-as-new", savedDoc],
  ]) {
    assert.equal(doc.license, maxFixture.license, `${label} license preserved`);
    assert.equal(
      doc.description,
      maxFixture.description,
      `${label} multiline description preserved`,
    );
    assert.equal(validateLocal(doc), true, `${label} local valid`);
    assert.equal(validatePortable(doc), true, `${label} portable valid`);
  }
});

test("rejects single overlong, empty, or wrong-type metadata mutations with exact instance paths on copies of each output", async (t) => {
  const { savedDoc, updatedDoc } = await createUpdateAndSaveOutputs(t);

  const mutations = [
    {
      label: "overlong license",
      instancePath: "/license",
      keyword: "maxLength",
      apply: (doc) => {
        doc.license = "L".repeat(129);
      },
    },
    {
      label: "empty license",
      instancePath: "/license",
      keyword: "minLength",
      apply: (doc) => {
        doc.license = "";
      },
    },
    {
      label: "wrong-type license",
      instancePath: "/license",
      keyword: "type",
      apply: (doc) => {
        doc.license = 404;
      },
    },
    {
      label: "overlong description",
      instancePath: "/description",
      keyword: "maxLength",
      apply: (doc) => {
        doc.description = "d".repeat(501);
      },
    },
    {
      label: "empty description",
      instancePath: "/description",
      keyword: "minLength",
      apply: (doc) => {
        doc.description = "";
      },
    },
    {
      label: "wrong-type description",
      instancePath: "/description",
      keyword: "type",
      apply: (doc) => {
        doc.description = true;
      },
    },
    {
      label: "overlong category",
      instancePath: "/category",
      keyword: "maxLength",
      apply: (doc) => {
        doc.category = "c".repeat(65);
      },
    },
    {
      label: "empty category",
      instancePath: "/category",
      keyword: "minLength",
      apply: (doc) => {
        doc.category = "";
      },
    },
    {
      label: "wrong-type category",
      instancePath: "/category",
      keyword: "type",
      apply: (doc) => {
        doc.category = ["testing"];
      },
    },
    {
      label: "overlong task item",
      instancePath: "/tasks/0",
      keyword: "maxLength",
      apply: (doc) => {
        doc.tasks[0] = "t".repeat(121);
      },
    },
    {
      label: "empty task item",
      instancePath: "/tasks/0",
      keyword: "minLength",
      apply: (doc) => {
        doc.tasks[0] = "";
      },
    },
    {
      label: "wrong-type task item",
      instancePath: "/tasks/0",
      keyword: "type",
      apply: (doc) => {
        doc.tasks[0] = 7;
      },
    },
    {
      label: "wrong-type tasks container",
      instancePath: "/tasks",
      keyword: "type",
      apply: (doc) => {
        doc.tasks = "verify release links";
      },
    },
  ];

  for (const [branch, output] of [
    ["updated", updatedDoc],
    ["save-as-new", savedDoc],
  ]) {
    const outputSnapshot = structuredClone(output);
    for (const mutation of mutations) {
      const copy = structuredClone(output);
      mutation.apply(copy);
      assertMatchesError(
        validateLocalSchema,
        copy,
        mutation.instancePath,
        mutation.keyword,
        `${branch} local: ${mutation.label}`,
      );
      assertMatchesError(
        validatePortableSchema,
        copy,
        mutation.instancePath,
        mutation.keyword,
        `${branch} portable: ${mutation.label}`,
      );
    }
    assert.deepEqual(
      output,
      outputSnapshot,
      `${branch} output stays unchanged`,
    );
    assert.equal(validateLocal(output), true);
    assert.equal(validatePortable(output), true);
  }
});

test("a valid origin change cannot mask a metadata failure in either output", async (t) => {
  const { savedDoc, updatedDoc } = await createUpdateAndSaveOutputs(t);

  const metadataFailures = [
    {
      label: "overlong license",
      instancePath: "/license",
      keyword: "maxLength",
      apply: (doc) => {
        doc.license = SUPPLEMENTARY.repeat(129);
      },
    },
    {
      label: "empty description",
      instancePath: "/description",
      keyword: "minLength",
      apply: (doc) => {
        doc.description = "";
      },
    },
    {
      label: "wrong-type category",
      instancePath: "/category",
      keyword: "type",
      apply: (doc) => {
        doc.category = 123;
      },
    },
    {
      label: "overlong task item",
      instancePath: "/tasks/0",
      keyword: "maxLength",
      apply: (doc) => {
        doc.tasks[0] = "x".repeat(121);
      },
    },
  ];

  for (const [branch, output] of [
    ["updated", updatedDoc],
    ["save-as-new", savedDoc],
  ]) {
    const switchedToUrl = structuredClone(output);
    delete switchedToUrl.items[1].package;
    switchedToUrl.items[1].url = "https://mcp.example.org/site-tools";
    assert.equal(
      validateLocal(switchedToUrl),
      true,
      `${branch}: valid package->url switch passes local`,
    );
    assert.equal(
      validatePortable(switchedToUrl),
      true,
      `${branch}: valid package->url switch passes portable`,
    );

    const originlessLocal = structuredClone(output);
    delete originlessLocal.items[1].package;
    assert.equal(
      validateLocal(originlessLocal),
      true,
      `${branch}: origin-less server passes local`,
    );
    assert.equal(
      validatePortable(originlessLocal),
      false,
      `${branch}: origin-less server is refused as portable`,
    );

    for (const failure of metadataFailures) {
      const switchedBad = structuredClone(switchedToUrl);
      failure.apply(switchedBad);
      assertMatchesError(
        validateLocalSchema,
        switchedBad,
        failure.instancePath,
        failure.keyword,
        `${branch} switched local: ${failure.label}`,
      );
      assertMatchesError(
        validatePortableSchema,
        switchedBad,
        failure.instancePath,
        failure.keyword,
        `${branch} switched portable: ${failure.label}`,
      );

      const originlessBad = structuredClone(originlessLocal);
      failure.apply(originlessBad);
      assertMatchesError(
        validateLocalSchema,
        originlessBad,
        failure.instancePath,
        failure.keyword,
        `${branch} origin-less local: ${failure.label}`,
      );
    }
  }
});
