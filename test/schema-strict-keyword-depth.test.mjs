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

const typoKeyword = "patern";

function compile(schemaCopy, entryPoint) {
  const ajv = new Ajv2020({ strict: true });
  addFormats(ajv);
  if (entryPoint === "local") return ajv.compile(schemaCopy);
  ajv.addSchema(schemaCopy);
  return ajv.compile({ $ref: `${schemaCopy.$id}#/$defs/portableBelt` });
}

// Follow only schema-bearing positions. Names in properties and $defs are
// labels, not schema keywords; each value they contain is itself a schema.
function schemaPositions(root) {
  const found = [];
  const seen = new WeakSet();

  function visit(node, path) {
    if (node === true || node === false) return;
    assert.equal(
      typeof node,
      "object",
      `schema at ${path || "/"} must be an object`,
    );
    if (seen.has(node)) return;
    seen.add(node);
    found.push({ path, node });

    for (const mapKeyword of [
      "$defs",
      "properties",
      "patternProperties",
      "dependentSchemas",
    ]) {
      const map = node[mapKeyword];
      if (map && typeof map === "object" && !Array.isArray(map)) {
        for (const [name, child] of Object.entries(map)) {
          visit(child, `${path}/${mapKeyword}/${name}`);
        }
      }
    }

    for (const keyword of [
      "items",
      "additionalProperties",
      "unevaluatedProperties",
      "contains",
      "propertyNames",
      "not",
      "if",
      "then",
      "else",
    ]) {
      const child = node[keyword];
      if (child !== undefined && typeof child === "object" && child !== null) {
        visit(child, `${path}/${keyword}`);
      }
    }

    for (const keyword of ["allOf", "anyOf", "oneOf", "prefixItems"]) {
      const children = node[keyword];
      if (Array.isArray(children)) {
        children.forEach((child, index) =>
          visit(child, `${path}/${keyword}/${index}`),
        );
      }
    }
  }

  visit(root, "");
  return found;
}

function atPath(root, path) {
  return path
    .split("/")
    .filter(Boolean)
    .reduce((node, segment) => node[segment], root);
}

function entryPointFor(path) {
  return path.startsWith("/$defs/portableBelt") ? "portable" : "local";
}

function mixedBelt() {
  return {
    format_version: 1,
    name: "strict-depth",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "site-check",
        repo: "github.com/example-org/skills",
        path: "skills/site-check",
        commit: "0123456789abcdef0123456789abcdef01234567",
      },
      {
        kind: "tool",
        server: "site-tools",
        package: "npm:@example-org/site-tools@1.2.3",
        tools: [
          { name: "check_page", fingerprint: `sha256:${"a".repeat(64)}` },
        ],
      },
    ],
  };
}

test("strict compilation rejects one misspelled keyword at every schema position", async (t) => {
  const positions = schemaPositions(schema);
  assert.ok(
    positions.some(({ path }) => path === ""),
    "root schema is covered",
  );
  assert.ok(
    positions.some(({ path }) => path.startsWith("/$defs/")),
    "definitions are covered",
  );
  assert.ok(
    positions.some(({ path }) => /\/(?:items|oneOf|allOf|anyOf)\//.test(path)),
    "array and composition members are covered",
  );
  assert.ok(
    positions.some(({ path }) => path === "/$defs/toolServer/not"),
    "origin exclusion is covered",
  );
  assert.ok(
    positions.some(({ path }) => path.startsWith("/$defs/portableBelt/")),
    "portable composition is covered",
  );

  for (const { path } of positions) {
    await t.test(path || "root", () => {
      const copy = structuredClone(schema);
      atPath(copy, path)[typoKeyword] = "^intentional-unknown-keyword$";
      const entryPoint = entryPointFor(path);
      assert.throws(
        () => compile(copy, entryPoint),
        (error) => {
          assert.match(
            error.message,
            new RegExp(`unknown keyword: \\"?${typoKeyword}\\"?`),
          );
          return true;
        },
        `${entryPoint} compilation should identify ${typoKeyword} at ${path || "/"}`,
      );
    });
  }
});

test("property and definition names are not treated as schema keywords", () => {
  const copy = structuredClone(schema);
  copy.properties[typoKeyword] = { type: "string" };
  copy.$defs[typoKeyword] = { type: "string" };
  assert.doesNotThrow(() => compile(copy, "local"));
});

test("both unmodified entry points accept a mixed belt fixture", () => {
  const value = mixedBelt();
  const local = compile(schema, "local");
  const portable = compile(schema, "portable");
  assert.equal(local(value), true, JSON.stringify(local.errors));
  assert.equal(portable(value), true, JSON.stringify(portable.errors));
});
