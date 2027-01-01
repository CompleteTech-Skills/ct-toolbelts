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
const ajv = new Ajv2020({ strict: true });
addFormats(ajv);
const validators = {
  local: ajv.compile(schema),
  portable: ajv.compile({ $ref: `${schema.$id}#/$defs/portableBelt` }),
};
const modes = ["local", "portable"];

function makeBelt() {
  return {
    format_version: 1,
    name: "field-types",
    version: "1.2.3",
    description: "Synthetic mixed belt.",
    license: "CC-BY-4.0",
    tasks: ["check a site", "review a release"],
    category: "testing-and-quality",
    items: [
      {
        kind: "skill",
        name: "site-check",
        repo: "github.com/example-org/site-skills",
        path: "skills/site-check",
        commit: "0123456789abcdef0123456789abcdef01234567",
        found_on: ["skills.sh", "skillsmp"],
      },
      {
        kind: "tool",
        server: "package-tools",
        package: "npm:@example-org/package-tools@1.2.3",
        tools: [
          {
            name: "check_page",
            fingerprint:
              "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          },
        ],
      },
      {
        kind: "tool",
        server: "remote-tools",
        url: "https://mcp.example.org/tools",
        tools: [
          {
            name: "review_page",
            fingerprint:
              "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          },
        ],
      },
    ],
  };
}

const cases = [
  {
    field: "belt.format_version",
    set: (b, v) => (b.format_version = v),
    values: ["1", true],
  },
  { field: "belt.name", set: (b, v) => (b.name = v), values: [7, false] },
  { field: "belt.version", set: (b, v) => (b.version = v), values: [7, false] },
  {
    field: "belt.description",
    set: (b, v) => (b.description = v),
    values: [null, 7, false],
  },
  {
    field: "belt.license",
    set: (b, v) => (b.license = v),
    values: [null, 7, false],
  },
  {
    field: "belt.tasks",
    set: (b, v) => (b.tasks = v),
    values: [null, { task: "check" }],
  },
  {
    field: "belt.tasks[0]",
    set: (b, v) => (b.tasks[0] = v),
    values: [7, false, null],
  },
  {
    field: "belt.category",
    set: (b, v) => (b.category = v),
    values: [null, 7, false],
  },
  {
    field: "belt.items",
    set: (b, v) => (b.items = v),
    values: [null, { kind: "skill" }],
  },
  {
    field: "skill.kind",
    set: (b, v) => (b.items[0].kind = v),
    values: [7, false],
  },
  {
    field: "skill.name",
    set: (b, v) => (b.items[0].name = v),
    values: [7, false],
  },
  {
    field: "skill.repo",
    set: (b, v) => (b.items[0].repo = v),
    values: [7, false],
  },
  {
    field: "skill.path",
    set: (b, v) => (b.items[0].path = v),
    values: [7, false],
  },
  {
    field: "skill.commit",
    set: (b, v) => (b.items[0].commit = v),
    values: [7, false],
  },
  {
    field: "skill.found_on",
    set: (b, v) => (b.items[0].found_on = v),
    values: [null, { source: "skills.sh" }],
  },
  {
    field: "skill.found_on[0]",
    set: (b, v) => (b.items[0].found_on[0] = v),
    values: [7, false, null],
  },
  {
    field: "server.kind",
    set: (b, v) => (b.items[1].kind = v),
    values: [7, false],
  },
  {
    field: "server.server",
    set: (b, v) => (b.items[1].server = v),
    values: [7, false],
  },
  {
    field: "server.package",
    set: (b, v) => (b.items[1].package = v),
    values: [null, 7, false],
  },
  {
    field: "server.url",
    set: (b, v) => (b.items[2].url = v),
    values: [null, 7, false],
  },
  {
    field: "server.tools",
    set: (b, v) => (b.items[1].tools = v),
    values: [null, { name: "check_page" }],
  },
  {
    field: "tool.name",
    set: (b, v) => (b.items[1].tools[0].name = v),
    values: [7, false],
  },
  {
    field: "tool.fingerprint",
    set: (b, v) => (b.items[1].tools[0].fingerprint = v),
    values: [7, false],
  },
  {
    field: "server.tools[0]",
    set: (b, v) => (b.items[1].tools[0] = v),
    values: [null, "check_page"],
  },
];

function assertAccepted(text, mode, label) {
  const document = JSON.parse(text);
  assert.equal(
    validators[mode](document),
    true,
    `${label} (${mode}): Ajv positive control`,
  );
  const result = readBelt(text, mode);
  assert.equal(
    result.ok,
    true,
    `${label} (${mode}): readBelt positive control`,
  );
}

function assertRejected(text, mode, field, label) {
  const document = JSON.parse(text);
  const original = structuredClone(document);
  let valid;
  assert.doesNotThrow(() => {
    valid = validators[mode](document);
  }, `${field} (${mode}, ${label}): Ajv must not throw`);
  assert.equal(valid, false, `${field} (${mode}, ${label}): Ajv must reject`);
  assert.deepEqual(
    document,
    original,
    `${field} (${mode}, ${label}): Ajv must not coerce`,
  );

  let result;
  assert.doesNotThrow(() => {
    result = readBelt(text, mode);
  }, `${field} (${mode}, ${label}): readBelt must not throw`);
  assert.equal(
    result.ok,
    false,
    `${field} (${mode}, ${label}): readBelt must reject`,
  );
}

test("wrong field types are rejected consistently by both belt validators", async (t) => {
  const positiveText = JSON.stringify(makeBelt());
  for (const mode of modes) assertAccepted(positiveText, mode, "mixed belt");

  for (const entry of cases) {
    for (const value of entry.values) {
      const label = `${entry.field} = ${JSON.stringify(value)}`;
      const invalid = makeBelt();
      entry.set(invalid, value);
      const text = JSON.stringify(invalid);
      await t.test(label, () => {
        for (const mode of modes) {
          assertAccepted(positiveText, mode, `${entry.field} positive control`);
          assertRejected(text, mode, entry.field, label);
        }
      });
    }
  }

  const originless = makeBelt();
  delete originless.items[1].package;
  const originlessText = JSON.stringify(originless);
  assertAccepted(originlessText, "local", "saved server with omitted origin");
  const explicitNull = structuredClone(originless);
  explicitNull.items[1].package = null;
  const explicitNullText = JSON.stringify(explicitNull);
  assertRejected(
    explicitNullText,
    "local",
    "server.package",
    "saved server with explicit null origin",
  );
  assert.equal(
    validators.portable(JSON.parse(originlessText)),
    false,
    "portable mode rejects saved server with omitted origin",
  );
  assert.equal(
    readBelt(originlessText, "portable").ok,
    false,
    "portable readBelt rejects saved server with omitted origin",
  );
});
