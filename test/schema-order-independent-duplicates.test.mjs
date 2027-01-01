import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const schema = JSON.parse(
  await readFile(
    new URL("../packages/core/src/belt.schema.json", import.meta.url),
    "utf8",
  ),
);

const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);
const validators = {
  local: ajv.compile(schema),
  portable: ajv.compile({ $ref: `${schema.$id}#/$defs/portableBelt` }),
};

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const FP_A = `sha256:${"a".repeat(64)}`;
const FP_B = `sha256:${"b".repeat(64)}`;

function reverseKeys(value) {
  return Object.fromEntries(Object.entries(value).reverse());
}

function makeSkill(overrides = {}) {
  return {
    kind: "skill",
    name: "site-review",
    repo: "github.com/example-org/skills",
    path: "skills/site-review",
    commit: COMMIT,
    found_on: ["skills.sh", "skillsmp"],
    ...overrides,
  };
}

function makeTool(name, fingerprint = FP_A) {
  return { name, fingerprint };
}

function makeServer(server, tools, url = `https://mcp.example.org/${server}`) {
  return { kind: "tool", server, url, tools };
}

function makeBelt(items) {
  return {
    format_version: 1,
    name: "order-independent-duplicates",
    version: "1.0.0",
    items,
  };
}

function capture(validate, document) {
  const accepted = validate(document);
  return {
    accepted,
    errors: (validate.errors ?? []).map((error) => structuredClone(error)),
  };
}

function uniqueErrors(errors, instancePath) {
  return errors.filter(
    (error) =>
      error.keyword === "uniqueItems" && error.instancePath === instancePath,
  );
}

function assertDuplicate(errors, instancePath, i, j, mode) {
  const matches = uniqueErrors(errors, instancePath);
  assert.equal(
    matches.length,
    1,
    `${mode}: uniqueItems at ${instancePath}: ${JSON.stringify(errors)}`,
  );
  assert.deepEqual(matches[0].params, { i, j }, `${mode}: duplicate positions`);
}

function assertReaderIdentity(document, mode, message, field) {
  const result = readBelt(JSON.stringify(document), mode);
  assert.equal(
    result.ok,
    false,
    `${mode}: reader should reject identity duplicate`,
  );
  assert.ok(
    result.problems.some(
      (problem) => problem.message === message && problem.field === field,
    ),
    `${mode}: expected ${message} at ${field}; got ${JSON.stringify(result)}`,
  );
}

test("strict Ajv uniqueItems compares objects independent of property order", async (t) => {
  const validSiblingSkill = makeSkill({
    name: "other-skill",
    path: "skills/other-skill",
    repo: "github.com/example-org/other-skills",
  });
  const validSiblingServer = makeServer("other-tools", [
    makeTool("other_check", FP_B),
  ]);
  const validSiblingTool = makeTool("check_images", FP_B);

  const cases = [
    {
      name: "skills at /items",
      document: makeBelt([
        makeSkill(),
        validSiblingSkill,
        reverseKeys(makeSkill()),
      ]),
      path: "/items",
      i: 2,
      j: 0,
      readerMessage: "Duplicate entry.",
      readerField: "items[2]",
    },
    {
      name: "whole servers at /items, including reordered nested tool keys",
      document: makeBelt([
        makeServer("site-tools", [makeTool("check_links"), validSiblingTool]),
        validSiblingServer,
        reverseKeys(
          makeServer("site-tools", [
            reverseKeys(makeTool("check_links")),
            reverseKeys(validSiblingTool),
          ]),
        ),
      ]),
      path: "/items",
      i: 2,
      j: 0,
      readerMessage: "Duplicate entry.",
      readerField: "items[2]",
    },
    {
      name: "nested tools at /items/0/tools",
      document: makeBelt([
        makeServer("site-tools", [
          makeTool("check_links"),
          validSiblingTool,
          reverseKeys(makeTool("check_links")),
        ]),
      ]),
      path: "/items/0/tools",
      i: 2,
      j: 0,
      readerMessage: "Duplicate entry.",
      readerField: "items[0].tools[2]",
    },
  ];

  for (const entry of cases) {
    await t.test(entry.name, () => {
      const before = structuredClone(entry.document);
      for (const [mode, validate] of Object.entries(validators)) {
        const result = capture(validate, entry.document);
        assert.equal(result.accepted, false, `${mode}: duplicate rejected`);
        assertDuplicate(result.errors, entry.path, entry.i, entry.j, mode);
        assertReaderIdentity(
          entry.document,
          mode,
          entry.readerMessage,
          entry.readerField,
        );
        assert.deepEqual(
          entry.document,
          before,
          `${mode}: input remains unchanged`,
        );
      }
    });
  }
});

test("structural distinctions still reach the reader's identity rules", async (t) => {
  const cases = [
    {
      name: "one changed nested tool fingerprint",
      document: makeBelt([
        makeServer("site-tools", [
          makeTool("check_links", FP_A),
          makeTool("other_check", FP_B),
          makeTool("check_links", FP_B),
        ]),
      ]),
      path: "/items/0/tools",
      message: "Tool name is repeated on this server.",
      field: "items[0].tools[2].name",
    },
    {
      name: "reordered ordered found_on array",
      document: makeBelt([
        makeSkill({ found_on: ["skills.sh", "skillsmp"] }),
        validSkillSibling(),
        reverseKeys(makeSkill({ found_on: ["skillsmp", "skills.sh"] })),
      ]),
      path: "/items",
      message: "Skill repository and path are repeated.",
      field: "items[2]",
    },
  ];

  for (const entry of cases) {
    await t.test(entry.name, () => {
      const before = structuredClone(entry.document);
      for (const [mode, validate] of Object.entries(validators)) {
        const result = capture(validate, entry.document);
        assert.equal(
          result.accepted,
          true,
          `${mode}: distinct structures pass schema`,
        );
        assert.deepEqual(uniqueErrors(result.errors, entry.path), []);
        assertReaderIdentity(entry.document, mode, entry.message, entry.field);
        assert.deepEqual(
          entry.document,
          before,
          `${mode}: input remains unchanged`,
        );
      }
    });
  }
});

function validSkillSibling() {
  return makeSkill({
    name: "other-skill",
    repo: "github.com/example-org/other-skills",
    path: "skills/other-skill",
  });
}

test("identical tool definitions on separate servers are valid", () => {
  const document = makeBelt([
    makeServer("site-tools", [makeTool("check_links")]),
    makeServer("docs-tools", [makeTool("check_links")]),
  ]);
  const before = structuredClone(document);

  for (const [mode, validate] of Object.entries(validators)) {
    const result = capture(validate, document);
    assert.equal(
      result.accepted,
      true,
      `${mode}: schema accepts cross-server tool names`,
    );
    assert.deepEqual(uniqueErrors(result.errors, "/items"), []);
    assert.equal(readBelt(JSON.stringify(document), mode).ok, true);
    assert.deepEqual(document, before, `${mode}: input remains unchanged`);
  }
});

test("reused validators leave every input document unchanged", () => {
  const documents = [
    makeBelt([makeSkill()]),
    makeBelt([makeSkill(), validSkillSibling(), reverseKeys(makeSkill())]),
    makeBelt([
      makeServer("site-tools", [
        makeTool("check_links"),
        reverseKeys(makeTool("check_links")),
      ]),
    ]),
  ];
  const before = structuredClone(documents);

  for (const validate of Object.values(validators)) {
    for (const document of documents) capture(validate, document);
  }

  assert.deepEqual(documents, before);
});
