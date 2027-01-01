import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { buildBeltRepairUndoHistory } from "../packages/core/src/belt-repair-undo-history.ts";

const schema = JSON.parse(
  await readFile(
    new URL("../packages/core/src/belt.schema.json", import.meta.url),
    "utf8",
  ),
);

const GOOD_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const BAD_COMMIT = "0123456789abcdef";
const GOOD_FINGERPRINT = `sha256:${"a".repeat(64)}`;
const BAD_FINGERPRINT = "sha256:bad";

function compileValidators() {
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  addFormats(ajv);
  return {
    local: ajv.compile(schema),
    portable: ajv.compile({ $ref: `${schema.$id}#/$defs/portableBelt` }),
  };
}

function makeSkill(commit) {
  return {
    kind: "skill",
    name: "site-check",
    repo: "github.com/example-org/sample-skills",
    path: "skills/site-check",
    commit,
  };
}

function makeAddressedServer(fingerprint) {
  return {
    kind: "tool",
    server: "remote-tools",
    url: "https://mcp.example.org/tools",
    tools: [{ name: "check_links", fingerprint }],
  };
}

function makeBelt(items) {
  return {
    format_version: 1,
    name: "nested-repair-undo",
    version: "1.0.0",
    description: "Belt for nested repair and undo schema recheck tests.",
    items,
  };
}

function toJsonText(belt, lineEnding = "\n") {
  return `${JSON.stringify(belt, null, 2)}\n`.replaceAll("\n", lineEnding);
}

function instancePathToField(instancePath) {
  const segments = instancePath.split("/").slice(1);
  let field = "";
  for (const segment of segments) {
    if (/^\d+$/.test(segment)) {
      field += `[${segment}]`;
    } else {
      field += field ? `.${segment}` : segment;
    }
  }
  return field || "$";
}

function patternErrorsByField(validate) {
  const byField = new Map();
  for (const error of validate.errors ?? []) {
    if (error.keyword !== "pattern") continue;
    const field = instancePathToField(error.instancePath);
    byField.set(field, error);
  }
  return byField;
}

function sortedFields(fields) {
  return [...fields].sort((left, right) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
}

function buildRevisionDocs() {
  return [
    makeBelt([makeSkill(BAD_COMMIT), makeAddressedServer(BAD_FINGERPRINT)]),
    makeBelt([makeSkill(GOOD_COMMIT), makeAddressedServer(BAD_FINGERPRINT)]),
    makeBelt([makeAddressedServer(BAD_FINGERPRINT), makeSkill(GOOD_COMMIT)]),
    makeBelt([makeAddressedServer(GOOD_FINGERPRINT), makeSkill(GOOD_COMMIT)]),
    makeBelt([makeAddressedServer(GOOD_FINGERPRINT), makeSkill(BAD_COMMIT)]),
    makeBelt([makeAddressedServer(GOOD_FINGERPRINT), makeSkill(GOOD_COMMIT)]),
  ];
}

const EXPECTED_STEPS = [
  {
    label: "initial two patterned errors in different nested items",
    ok: false,
    expectedErrors: [
      {
        field: "items[0].commit",
        instancePath: "/items/0/commit",
        pattern: schema.$defs.skill.properties.commit.pattern,
        status: "first-report",
      },
      {
        field: "items[1].tools[0].fingerprint",
        instancePath: "/items/1/tools/0/fingerprint",
        pattern: schema.$defs.tool.properties.fingerprint.pattern,
        status: "first-report",
      },
    ],
    resolvedFields: [],
  },
  {
    label: "repair first error (skill commit)",
    ok: false,
    expectedErrors: [
      {
        field: "items[1].tools[0].fingerprint",
        instancePath: "/items/1/tools/0/fingerprint",
        pattern: schema.$defs.tool.properties.fingerprint.pattern,
        status: "continuing",
        earlierRevision: 0,
      },
    ],
    resolvedFields: ["items[0].commit"],
  },
  {
    label: "reorder items with remaining error moving to index 0",
    ok: false,
    expectedErrors: [
      {
        field: "items[0].tools[0].fingerprint",
        instancePath: "/items/0/tools/0/fingerprint",
        pattern: schema.$defs.tool.properties.fingerprint.pattern,
        status: "continuing",
        earlierRevision: 1,
      },
    ],
    resolvedFields: [],
  },
  {
    label: "repair second error (addressed server tool fingerprint)",
    ok: true,
    expectedErrors: [],
    resolvedFields: ["items[0].tools[0].fingerprint"],
  },
  {
    label: "undo first edit at its new position (index 1)",
    ok: false,
    expectedErrors: [
      {
        field: "items[1].commit",
        instancePath: "/items/1/commit",
        pattern: schema.$defs.skill.properties.commit.pattern,
        status: "returned",
        earlierRevision: 0,
        resolvedAtRevision: 1,
      },
    ],
    resolvedFields: [],
  },
  {
    label: "final repaired document clears all errors",
    ok: true,
    expectedErrors: [],
    resolvedFields: ["items[1].commit"],
  },
];

for (const mode of ["local", "portable"]) {
  test(`${mode}: strict Ajv matches readBelt and undo history across repair, reorder, undo, and final repair`, async (t) => {
    const validators = compileValidators();
    const validate = validators[mode];
    const docs = buildRevisionDocs();
    const texts = docs.map((doc) => toJsonText(doc));
    const snapshot = texts.slice();

    const history = buildBeltRepairUndoHistory(texts, mode);
    assert.deepEqual(texts, snapshot);
    assert.equal(history.revisionCount, EXPECTED_STEPS.length);
    assert.equal(history.currentRevision, EXPECTED_STEPS.length - 1);
    assert.equal(history.currentOk, true);
    assert.deepEqual(history.diagnostics, []);
    assert.equal(Object.hasOwn(history, "belt"), false);

    for (let index = 0; index < EXPECTED_STEPS.length; index++) {
      const step = EXPECTED_STEPS[index];
      await t.test(`step ${index}: ${step.label}`, () => {
        const parsed = JSON.parse(texts[index]);
        const before = structuredClone(parsed);

        const accepted = validate(parsed);
        const ajvPatterns = patternErrorsByField(validate);
        assert.deepEqual(parsed, before, "validator must not mutate document");
        assert.equal(accepted, step.ok);

        const readerResult = readBelt(texts[index], mode);
        assert.equal(readerResult.ok, step.ok);

        const revision = history.revisions[index];
        assert.equal(revision.revision, index);
        assert.equal(revision.ok, step.ok);
        assert.equal(revision.syntaxFailure, false);
        assert.deepEqual(revision.deferred, []);
        assert.equal(Object.hasOwn(revision, "belt"), false);

        const expectedFields = sortedFields(
          step.expectedErrors.map((entry) => entry.field),
        );
        const ajvFields = sortedFields(ajvPatterns.keys());
        const readerFields = sortedFields(
          readerResult.ok
            ? []
            : readerResult.problems.map((problem) => problem.field),
        );
        const historyFields = sortedFields(
          revision.diagnostics.map((diagnostic) => diagnostic.field),
        );

        assert.deepEqual(ajvFields, expectedFields);
        assert.deepEqual(readerFields, expectedFields);
        assert.deepEqual(historyFields, expectedFields);

        assert.deepEqual(
          sortedFields(revision.resolved.map((problem) => problem.field)),
          sortedFields(step.resolvedFields),
        );

        for (const expected of step.expectedErrors) {
          const ajvError = ajvPatterns.get(expected.field);
          assert.ok(ajvError, `missing Ajv error for ${expected.field}`);
          assert.equal(ajvError.instancePath, expected.instancePath);
          assert.equal(ajvError.params.pattern, expected.pattern);

          const diagnostic = revision.diagnostics.find(
            (entry) => entry.field === expected.field,
          );
          assert.ok(
            diagnostic,
            `missing history diagnostic for ${expected.field}`,
          );
          assert.equal(diagnostic.status, expected.status);
          assert.equal(diagnostic.earlierRevision, expected.earlierRevision);
          assert.equal(
            diagnostic.resolvedAtRevision,
            expected.resolvedAtRevision,
          );
          assert.ok(Number.isInteger(diagnostic.line) && diagnostic.line >= 1);
        }

        if (step.ok) {
          assert.equal(validate.errors, null);
        }
      });
    }

    // Reusing the same compiled validator on the final valid JSON clears errors.
    const finalParsed = JSON.parse(texts.at(-1));
    assert.equal(validate(finalParsed), true);
    assert.equal(validate.errors, null);

    // CRLF-formatted JSON produces the same undo history diagnostics.
    const crlfTexts = docs.map((doc) => toJsonText(doc, "\r\n"));
    const crlfHistory = buildBeltRepairUndoHistory(crlfTexts, mode);
    assert.deepEqual(crlfHistory, history);
  });
}
