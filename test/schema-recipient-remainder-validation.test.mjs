import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { buildServerRefusalRemainder } from "../packages/core/src/server-refusal-remainder.ts";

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

const commit = "0123456789abcdef0123456789abcdef01234567";
const fingerprint = (digit) => `sha256:${digit.repeat(64)}`;
const skill = (name, path = `skills/${name}`) => ({
  kind: "skill",
  name,
  repo: "github.com/example-org/skills",
  path,
  commit,
});
const toolServer = (server, toolName, digit, origin = {}) => ({
  kind: "tool",
  server,
  ...origin,
  tools: [{ name: toolName, fingerprint: fingerprint(digit) }],
});
const belt = (items) => ({
  format_version: 1,
  name: "recipient-remainder-validation",
  version: "1.2.3",
  items,
});

function assertSchemaAndReader(document, mode, expected) {
  const validate = mode === "local" ? validateLocal : validatePortable;
  const schemaValid = validate(document);
  assert.equal(
    schemaValid,
    expected.schema,
    `${mode} schema: ${JSON.stringify(validate.errors)}`,
  );

  const result = readBelt(JSON.stringify(document), mode);
  assert.equal(
    result.ok,
    expected.reader,
    `${mode} reader: ${JSON.stringify(result)}`,
  );
  return result;
}

function makeRemainder(source, answers = {}, additionalKnown = []) {
  return buildServerRefusalRemainder({
    belt: source,
    known: [
      {
        server: "available-tools",
        package: "npm:@example-org/available-tools@1.2.3",
      },
      ...additionalKnown,
    ],
    answers,
  });
}

test("mixed recipient remainder becomes a portable document after unavailable servers are omitted", () => {
  const original = belt([
    skill("review-site"),
    toolServer("local-only", "inspect_local", "a"),
    toolServer("declined-tools", "scan_repo", "b", {
      package: "npm:@example-org/declined-tools@2.3.4",
    }),
    toolServer("available-tools", "read_status", "c", {
      package: "npm:@example-org/available-tools@1.2.3",
    }),
  ]);
  assertSchemaAndReader(original, "local", { schema: true, reader: true });
  assertSchemaAndReader(original, "portable", { schema: false, reader: false });

  const result = makeRemainder(original, { "declined-tools": "refuse" });
  assert.deepEqual(
    result.excluded.map(({ server, reason }) => [server, reason]),
    [
      ["local-only", "no-address"],
      ["declined-tools", "refused"],
    ],
  );
  assert.deepEqual(
    result.remainder.items.map((item) =>
      item.kind === "skill" ? item.name : item.server,
    ),
    ["review-site", "available-tools"],
  );
  assert.deepEqual(result.remainder.items[0], skill("review-site"));
  assert.deepEqual(
    result.remainder.items[1],
    toolServer("available-tools", "read_status", "c", {
      package: "npm:@example-org/available-tools@1.2.3",
    }),
  );
  const document = JSON.parse(JSON.stringify(result.remainder));
  assertSchemaAndReader(document, "local", { schema: true, reader: true });
  assertSchemaAndReader(document, "portable", { schema: true, reader: true });
});

test("one surviving member validates, while an empty remainder cannot represent a belt", () => {
  const oneLeft = makeRemainder(
    belt([
      toolServer("declined-tools", "scan_repo", "d", {
        package: "npm:@example-org/declined-tools@2.3.4",
      }),
      skill("only-survivor"),
    ]),
    { "declined-tools": "refuse" },
  ).remainder;
  assert.deepEqual(oneLeft.items, [skill("only-survivor")]);
  assertSchemaAndReader(oneLeft, "portable", { schema: true, reader: true });

  const empty = makeRemainder(
    belt([
      toolServer("declined-tools", "scan_repo", "e", {
        package: "npm:@example-org/declined-tools@2.3.4",
      }),
    ]),
    { "declined-tools": "refuse" },
  );
  const emptyDocument = empty.remainder;
  assert.equal(emptyDocument.items.length, 0);
  assertSchemaAndReader(emptyDocument, "local", {
    schema: false,
    reader: false,
  });
  assertSchemaAndReader(emptyDocument, "portable", {
    schema: false,
    reader: false,
  });
  assert.ok(
    validateLocal.errors?.some((error) => error.keyword === "minItems"),
  );
});

test("removing a middle refused server preserves both boundary members", () => {
  const result = makeRemainder(
    belt([
      skill("first-skill"),
      toolServer("middle-declined", "scan_repo", "f", {
        url: "https://mcp.example.org/middle-declined",
      }),
      toolServer("last-tools", "read_status", "1", {
        package: "npm:@example-org/last-tools@1.0.0",
      }),
    ]),
    { "middle-declined": "refuse" },
    [
      {
        server: "last-tools",
        package: "npm:@example-org/last-tools@1.0.0",
      },
    ],
  ).remainder;
  assert.deepEqual(
    result.items.map((item) =>
      item.kind === "skill" ? item.name : item.server,
    ),
    ["first-skill", "last-tools"],
  );
  assertSchemaAndReader(result, "portable", { schema: true, reader: true });
});

test("reader semantic duplicate rejection is distinct from schema failure", () => {
  const duplicateIdentity = belt([
    skill("first-name", "skills/shared"),
    skill("second-name", "skills/shared"),
  ]);
  assert.equal(validatePortable(duplicateIdentity), true);
  const result = assertSchemaAndReader(duplicateIdentity, "portable", {
    schema: true,
    reader: false,
  });
  assert.ok(
    result.problems.some((problem) =>
      problem.message.includes("repository and path are repeated"),
    ),
  );

  const schemaFailure = belt([toolServer("addressless", "local_check", "2")]);
  assertSchemaAndReader(schemaFailure, "local", { schema: true, reader: true });
  const portable = assertSchemaAndReader(schemaFailure, "portable", {
    schema: false,
    reader: false,
  });
  assert.ok(
    portable.problems.some((problem) => problem.field.startsWith("items[0]")),
  );
});
