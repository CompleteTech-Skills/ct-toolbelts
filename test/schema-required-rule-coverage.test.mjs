import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

const schema = JSON.parse(
  await readFile(
    new URL("../packages/core/src/belt.schema.json", import.meta.url),
    "utf8",
  ),
);

function validatorFor(mode, schemaCopy = schema) {
  const ajv = new Ajv2020({ strict: true });
  addFormats(ajv);
  if (mode === "local") return ajv.compile(schemaCopy);
  ajv.addSchema(schemaCopy);
  return ajv.compile({ $ref: `${schemaCopy.$id}#/$defs/portableBelt` });
}

const modes = ["local", "portable"];
const skill = () => ({
  kind: "skill",
  name: "site-check",
  repo: "github.com/example-org/skills",
  path: "skills/site-check",
  commit: "0123456789abcdef0123456789abcdef01234567",
});
const tool = () => ({
  name: "check_page",
  fingerprint: `sha256:${"a".repeat(64)}`,
});
const server = (origin = "package") => ({
  kind: "tool",
  server: "site-tools",
  ...(origin === "package"
    ? { package: "npm:@example-org/site-tools@1.2.3" }
    : origin === "url"
      ? { url: "https://mcp.example.org/site-tools" }
      : {}),
  tools: [tool()],
});
const belt = (items, optional = true) => ({
  format_version: 1,
  name: "required-rules",
  version: "1.0.0",
  ...(optional
    ? {
        description: "A valid witness for required-field coverage.",
        license: "CC-BY-4.0",
        tasks: ["check a site"],
        category: "testing-and-quality",
      }
    : {}),
  items,
});

function validate(mode, value, schemaCopy = schema) {
  const compiled = validatorFor(mode, schemaCopy);
  const valid = compiled(value);
  return { valid, errors: compiled.errors ?? [] };
}

function relaxRequired(targetSchema, property) {
  const copy = structuredClone(schema);
  let current = copy;
  for (const key of targetSchema) current = current[key];
  current.required = current.required.filter(
    (required) => required !== property,
  );
  return copy;
}

const requirements = [
  {
    label: "belt.format_version",
    schemaPath: [],
    path: "",
    property: "format_version",
    witness: () => belt([skill()]),
    remove(value) {
      delete value.format_version;
    },
  },
  {
    label: "belt.name",
    schemaPath: [],
    path: "",
    property: "name",
    witness: () => belt([skill()]),
    remove(value) {
      delete value.name;
    },
  },
  {
    label: "belt.version",
    schemaPath: [],
    path: "",
    property: "version",
    witness: () => belt([skill()]),
    remove(value) {
      delete value.version;
    },
  },
  {
    label: "belt.items",
    schemaPath: [],
    path: "",
    property: "items",
    witness: () => belt([skill()]),
    remove(value) {
      delete value.items;
    },
  },
  ...[
    ["kind", "skill"],
    ["name", "skill"],
    ["repo", "skill"],
    ["path", "skill"],
    ["commit", "skill"],
  ].map(([property, definition]) => ({
    label: `${definition}.${property}`,
    schemaPath: ["$defs", definition],
    path: "/items/0",
    property,
    witness: () => belt([skill()]),
    remove(value) {
      delete value.items[0][property];
    },
  })),
  ...[
    ["kind", "toolServer"],
    ["server", "toolServer"],
    ["tools", "toolServer"],
  ].map(([property, definition]) => ({
    label: `${definition}.${property}`,
    schemaPath: ["$defs", definition],
    path: "/items/0",
    property,
    witness: () => belt([server()]),
    remove(value) {
      delete value.items[0][property];
    },
  })),
  ...["name", "fingerprint"].map((property) => ({
    label: `tool.${property}`,
    schemaPath: ["$defs", "tool"],
    path: "/items/0/tools/0",
    property,
    witness: () => belt([server()]),
    remove(value) {
      delete value.items[0].tools[0][property];
    },
  })),
];

for (const mode of modes) {
  test(`${mode}: every required property rejects its individual omission`, async (t) => {
    for (const rule of requirements) {
      await t.test(rule.label, () => {
        const witness = rule.witness();
        assert.equal(validate(mode, witness).valid, true, "valid witness");

        const missing = structuredClone(witness);
        rule.remove(missing);
        const result = validate(mode, missing);
        assert.equal(result.valid, false, "omission must fail validation");
        assert.ok(
          result.errors.some(
            (error) =>
              error.keyword === "required" &&
              error.instancePath === rule.path &&
              error.params.missingProperty === rule.property,
          ),
          `expected required error at ${rule.path || "/"} for ${rule.property}; got ${JSON.stringify(result.errors)}`,
        );

        const relaxed = relaxRequired(rule.schemaPath, rule.property);
        assert.equal(
          validate(mode, missing, relaxed).valid,
          true,
          "relaxing only this schema requirement accepts the same fixture",
        );
      });
    }
  });
}

test("portable server origin is an either/or requirement", async (t) => {
  // The portable anyOf alternatives require a package OR a URL. Each
  // alternative's `required` error is expected while the other branch passes;
  // neither origin field is independently mandatory when the other is present.
  for (const mode of modes) {
    await t.test(
      `${mode}: package and URL each satisfy portable origin`,
      () => {
        assert.equal(validate(mode, belt([server("package")])).valid, true);
        assert.equal(validate(mode, belt([server("url")])).valid, true);
      },
    );
  }

  assert.equal(validate("local", belt([server(null)])).valid, true);
  const noOrigin = validate("portable", belt([server(null)]));
  assert.equal(noOrigin.valid, false);
  assert.ok(
    noOrigin.errors.some(
      (error) => error.keyword === "anyOf" && error.instancePath === "/items/0",
    ),
    `expected portable origin anyOf error; got ${JSON.stringify(noOrigin.errors)}`,
  );
});

test("optional omissions remain valid in local and portable modes", async (t) => {
  for (const mode of modes) {
    await t.test(mode, () => {
      const value = belt([server("package"), skill()], false);
      delete value.items[1].found_on;
      assert.equal(validate(mode, value).valid, true);

      const localServer = belt([server(null)], false);
      assert.equal(validate(mode, localServer).valid, mode === "local");
    });
  }
});
