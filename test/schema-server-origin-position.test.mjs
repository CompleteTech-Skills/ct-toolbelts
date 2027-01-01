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
const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);
const validateLocal = ajv.compile(schema);
const validatePortable = ajv.compile({
  $ref: `${schema.$id}#/$defs/portableBelt`,
});

const skill = (name) => ({
  kind: "skill",
  name,
  repo: "github.com/example-org/skills",
  path: `skills/${name}`,
  commit: "0123456789abcdef0123456789abcdef01234567",
});
const tool = (name) => ({
  name,
  fingerprint: `sha256:${"a".repeat(64)}`,
});
const server = (name, origin, toolName = `${name}_check`) => ({
  kind: "tool",
  server: name,
  ...(origin === "package"
    ? { package: `npm:@example-org/${name}@1.2.3` }
    : origin === "url"
      ? { url: `https://mcp.example.org/${name}` }
      : {}),
  tools: [tool(toolName)],
});

function belt(items) {
  return {
    format_version: 1,
    name: "server-origin-positions",
    version: "1.0.0",
    items,
  };
}

function positionalItems(position, target) {
  const items = [
    server("first-other", "package"),
    skill("first-skill"),
    server("middle-other", "url"),
    skill("middle-skill"),
    server("last-other", "package"),
  ];
  const index = { first: 0, middle: 2, last: 4 }[position];
  items[index] = target;
  return { items, index };
}

function assertOriginError(validator, value, keyword, index) {
  assert.equal(validator(value), false);
  assert.ok(
    validator.errors?.some(
      (error) =>
        error.keyword === keyword && error.instancePath === `/items/${index}`,
    ),
    `expected ${keyword} at /items/${index}; got ${JSON.stringify(validator.errors)}`,
  );
}

test("strict local and portable entry points accept every origin at each position", async (t) => {
  for (const position of ["first", "middle", "last"]) {
    for (const origin of ["package", "url", "addressless"]) {
      await t.test(`${origin} at ${position}`, () => {
        const target = server(`target-${position}`, origin);
        const { items } = positionalItems(position, target);
        const value = belt(items);
        assert.equal(validateLocal(value), true);
        assert.equal(validatePortable(value), origin !== "addressless");
        if (origin === "addressless") {
          const index = { first: 0, middle: 2, last: 4 }[position];
          assertOriginError(validatePortable, value, "anyOf", index);
        }
      });
    }
  }
});

test("one addressless server fails portable validation at its own item only", async (t) => {
  for (const position of ["first", "middle", "last"]) {
    await t.test(position, () => {
      const { items, index } = positionalItems(
        position,
        server(`missing-${position}`, "addressless"),
      );
      const value = belt(items);
      assert.equal(validateLocal(value), true);
      assertOriginError(validatePortable, value, "anyOf", index);
      assert.equal(
        validatePortable.errors.filter((error) => error.keyword === "anyOf")
          .length,
        1,
      );
    });
  }
});

test("conflicting origins fail and a valid origin restores each position", async (t) => {
  for (const position of ["first", "middle", "last"]) {
    await t.test(position, () => {
      const { items, index } = positionalItems(
        position,
        server(`conflict-${position}`, "package"),
      );
      const target = items[index];
      target.url = `https://mcp.example.org/${target.server}`;
      const conflicting = belt(items);
      assertOriginError(validateLocal, conflicting, "oneOf", index);
      assertOriginError(validatePortable, conflicting, "oneOf", index);

      delete target.url;
      const restored = belt(items);
      assert.equal(validateLocal(restored), true);
      assert.equal(validatePortable(restored), true);
    });
  }
});

test("multiple addressless servers retain distinct tools and fail portable validation individually", () => {
  const first = server("local-first", "addressless", "inspect_first");
  const last = server("local-last", "addressless", "inspect_last");
  const value = belt([skill("nearby"), first, server("remote", "url"), last]);

  assert.notEqual(first.tools[0].name, last.tools[0].name);
  assert.equal(validateLocal(value), true);
  assertOriginError(validatePortable, value, "anyOf", 1);
  assert.ok(
    validatePortable.errors?.some(
      (error) => error.keyword === "anyOf" && error.instancePath === "/items/3",
    ),
    `expected second portable origin error at /items/3; got ${JSON.stringify(validatePortable.errors)}`,
  );
});
