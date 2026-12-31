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

function compile(root) {
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  addFormats(ajv);
  return {
    local: ajv.compile(root),
    portable: ajv.compile({ $ref: `${root.$id}#/$defs/portableBelt` }),
  };
}

const validators = compile(schema);

function stringLimits(root) {
  const limits = [];

  function visit(node, path, refStack = new Set()) {
    for (const keyword of ["minLength", "maxLength"]) {
      if (node[keyword] !== undefined) {
        limits.push({ path, keyword, limit: node[keyword], node });
      }
    }

    if (node.$ref?.startsWith("#/$defs/")) {
      const name = node.$ref.slice("#/$defs/".length);
      if (!refStack.has(name)) {
        visit(root.$defs[name], path, new Set(refStack).add(name));
      }
    }
    for (const [key, child] of Object.entries(node.properties ?? {})) {
      visit(child, `${path}/${key}`, refStack);
    }
    if (node.items && typeof node.items === "object") {
      visit(node.items, `${path}/*`, refStack);
    }
    for (const child of [
      ...(node.oneOf ?? []),
      ...(node.anyOf ?? []),
      ...(node.allOf ?? []),
    ]) {
      visit(child, path, refStack);
    }
  }

  visit(root, "");
  return limits;
}

const repeatToLength = (prefix, suffix, length) =>
  `${prefix}${"a".repeat(length - prefix.length - suffix.length)}${suffix}`;

const cases = [
  {
    path: "/name",
    keyword: "minLength",
    limit: 1,
    instancePath: "/name",
    valid: "a",
    invalid: "",
    set: (belt, value) => (belt.name = value),
    patternRedundant: true,
  },
  {
    path: "/name",
    keyword: "maxLength",
    limit: 64,
    instancePath: "/name",
    valid: "a".repeat(64),
    invalid: "a".repeat(65),
    set: (belt, value) => (belt.name = value),
  },
  {
    path: "/version",
    keyword: "maxLength",
    limit: 64,
    instancePath: "/version",
    valid: `1.2.3+${"a".repeat(58)}`,
    invalid: `1.2.3+${"a".repeat(59)}`,
    set: (belt, value) => (belt.version = value),
  },
  {
    path: "/description",
    keyword: "minLength",
    limit: 1,
    instancePath: "/description",
    valid: "a",
    invalid: "",
    set: (belt, value) => (belt.description = value),
  },
  {
    path: "/description",
    keyword: "maxLength",
    limit: 500,
    instancePath: "/description",
    valid: "a".repeat(500),
    invalid: "a".repeat(501),
    set: (belt, value) => (belt.description = value),
  },
  {
    path: "/license",
    keyword: "minLength",
    limit: 1,
    instancePath: "/license",
    valid: "a",
    invalid: "",
    set: (belt, value) => (belt.license = value),
  },
  {
    path: "/license",
    keyword: "maxLength",
    limit: 128,
    instancePath: "/license",
    valid: "a".repeat(128),
    invalid: "a".repeat(129),
    set: (belt, value) => (belt.license = value),
  },
  {
    path: "/tasks/*",
    keyword: "minLength",
    limit: 1,
    instancePath: "/tasks/0",
    valid: "a",
    invalid: "",
    set: (belt, value) => (belt.tasks = [value]),
  },
  {
    path: "/tasks/*",
    keyword: "maxLength",
    limit: 120,
    instancePath: "/tasks/0",
    valid: "a".repeat(120),
    invalid: "a".repeat(121),
    set: (belt, value) => (belt.tasks = [value]),
  },
  {
    path: "/category",
    keyword: "minLength",
    limit: 1,
    instancePath: "/category",
    valid: "a",
    invalid: "",
    set: (belt, value) => (belt.category = value),
  },
  {
    path: "/category",
    keyword: "maxLength",
    limit: 64,
    instancePath: "/category",
    valid: "a".repeat(64),
    invalid: "a".repeat(65),
    set: (belt, value) => (belt.category = value),
  },
  ...["/items/*/name", "/items/*/server"].map((path) => ({
    path,
    keyword: "minLength",
    limit: 1,
    instancePath:
      path === "/items/*/server" ? "/items/1/server" : "/items/0/name",
    valid: "a",
    invalid: "",
    patternRedundant: true,
    set(belt, value) {
      if (path === "/items/*/name") belt.items[0].name = value;
      else belt.items[1].server = value;
    },
  })),
  ...["/items/*/name", "/items/*/server"].map((path) => ({
    path,
    keyword: "maxLength",
    limit: 64,
    instancePath:
      path === "/items/*/name" ? "/items/0/name" : "/items/1/server",
    valid: "a".repeat(64),
    invalid: "a".repeat(65),
    set(belt, value) {
      if (path === "/items/*/name") belt.items[0].name = value;
      else belt.items[1].server = value;
    },
  })),
  {
    path: "/items/*/repo",
    keyword: "maxLength",
    limit: 200,
    instancePath: "/items/0/repo",
    valid: repeatToLength("github.com/a/", "", 200),
    invalid: repeatToLength("github.com/a/", "", 201),
    set: (belt, value) => (belt.items[0].repo = value),
  },
  {
    path: "/items/*/path",
    keyword: "maxLength",
    limit: 240,
    instancePath: "/items/0/path",
    valid: "a".repeat(240),
    invalid: "a".repeat(241),
    set: (belt, value) => (belt.items[0].path = value),
  },
  {
    path: "/items/*/package",
    keyword: "maxLength",
    limit: 256,
    instancePath: "/items/1/package",
    valid: `npm:${"a".repeat(246)}@1.2.3`,
    invalid: `npm:${"a".repeat(247)}@1.2.3`,
    set: (belt, value) => (belt.items[1].package = value),
  },
  {
    path: "/items/*/url",
    keyword: "maxLength",
    limit: 2048,
    instancePath: "/items/1/url",
    valid: `https://example.org/${"a".repeat(2028)}`,
    invalid: `https://example.org/${"a".repeat(2029)}`,
    set(belt, value) {
      delete belt.items[1].package;
      belt.items[1].url = value;
    },
  },
];

function makeBelt() {
  return {
    format_version: 1,
    name: "length-witnesses",
    version: "1.2.3",
    description: "A valid belt.",
    license: "CC-BY-4.0",
    tasks: ["check a site"],
    category: "testing-and-quality",
    items: [
      {
        kind: "skill",
        name: "site-check",
        repo: "github.com/example-org/skills",
        path: "skills/site-check",
        commit: "a".repeat(40),
      },
      {
        kind: "tool",
        server: "site-tools",
        package: "npm:site-tools@1.2.3",
        tools: [
          { name: "check_page", fingerprint: `sha256:${"b".repeat(64)}` },
        ],
      },
    ],
  };
}

test("explicit witnesses inventory every reachable string length limit", () => {
  const discovered = stringLimits(schema).map(({ path, keyword, limit }) => ({
    path,
    keyword,
    limit,
  }));
  const expected = cases.map(({ path, keyword, limit }) => ({
    path,
    keyword,
    limit,
  }));
  const sort = (entries) =>
    entries.sort((a, b) =>
      `${a.path}:${a.keyword}`.localeCompare(`${b.path}:${b.keyword}`),
    );
  assert.deepEqual(sort(discovered), sort(expected));

  for (const example of cases) {
    assert.equal([...example.valid].length, example.limit);
    assert.equal(
      [...example.invalid].length,
      example.keyword === "minLength" ? example.limit - 1 : example.limit + 1,
    );

    const discoveredLimit = stringLimits(schema).find(
      (entry) =>
        entry.path === example.path && entry.keyword === example.keyword,
    );
    assert.ok(discoveredLimit, `${example.path} ${example.keyword} discovered`);

    for (const [mode, validate] of Object.entries(validators)) {
      const accepted = makeBelt();
      example.set(accepted, example.valid);
      assert.equal(
        validate(accepted),
        true,
        `${mode}: ${example.path} boundary`,
      );

      const rejected = makeBelt();
      example.set(rejected, example.invalid);
      assert.equal(
        validate(rejected),
        false,
        `${mode}: ${example.path} adjacent value`,
      );
      assert.ok(
        validate.errors.some(
          (error) =>
            error.keyword === example.keyword &&
            error.instancePath === example.instancePath,
        ),
        `${mode}: expected ${example.keyword} at ${example.instancePath}; got ${JSON.stringify(validate.errors)}`,
      );

      if (!example.patternRedundant) {
        const relaxed = structuredClone(schema);
        const matchingLimit = stringLimits(relaxed).find(
          (entry) =>
            entry.path === example.path && entry.keyword === example.keyword,
        );
        matchingLimit.node[example.keyword] =
          example.keyword === "minLength" ? 0 : example.limit + 1;
        const relaxedValidators = compile(relaxed);
        const admitted = makeBelt();
        example.set(admitted, example.invalid);
        assert.equal(
          relaxedValidators[mode](admitted),
          true,
          `${mode}: relaxing only ${example.path} ${example.keyword} admits adjacent value`,
        );
      }
    }
  }

  for (const example of cases.filter(
    ({ patternRedundant }) => patternRedundant,
  )) {
    const entry = stringLimits(schema).find(
      ({ path, keyword }) =>
        path === example.path && keyword === example.keyword,
    );
    assert.equal(new RegExp(entry.node.pattern).test(""), false);
  }
});
