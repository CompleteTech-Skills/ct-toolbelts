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

const ajv = new Ajv2020({ strict: true });
addFormats(ajv);
const validators = {
  local: ajv.compile(schema),
  portable: ajv.compile({ $ref: `${schema.$id}#/$defs/portableBelt` }),
};

function patternFields(root) {
  const fields = [];

  function visit(node, path, refStack = new Set()) {
    if (node.pattern !== undefined) {
      fields.push({ path, pattern: node.pattern });
    }

    if (node.$ref?.startsWith("#/$defs/")) {
      const name = node.$ref.slice("#/$defs/".length);
      if (!refStack.has(name)) {
        const nextStack = new Set(refStack).add(name);
        visit(root.$defs[name], path, nextStack);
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
  return fields;
}

const examples = [
  { path: "/name", value: "bad name", instancePath: "/name" },
  { path: "/version", value: "01.2.3", instancePath: "/version" },
  {
    path: "/items/*/name",
    value: "bad name",
    instancePath: "/items/0/name",
  },
  {
    path: "/items/*/repo",
    value: "../skills",
    instancePath: "/items/0/repo",
  },
  {
    path: "/items/*/path",
    value: "../skills",
    instancePath: "/items/0/path",
  },
  {
    path: "/items/*/commit",
    value: "main",
    instancePath: "/items/0/commit",
  },
  {
    path: "/items/*/found_on/*",
    value: "-source",
    instancePath: "/items/0/found_on/0",
  },
  {
    path: "/items/*/server",
    value: "bad name",
    instancePath: "/items/1/server",
  },
  {
    path: "/items/*/package",
    value: "npm:site-tools@latest",
    instancePath: "/items/1/package",
  },
  {
    path: "/items/*/url",
    value: "http://mcp.example.org/tools",
    instancePath: "/items/1/url",
  },
  {
    path: "/items/*/tools/*/name",
    value: "bad name",
    instancePath: "/items/1/tools/0/name",
  },
  {
    path: "/items/*/tools/*/fingerprint",
    value: `sha256:${"A".repeat(64)}`,
    instancePath: "/items/1/tools/0/fingerprint",
  },
];

function makeBelt() {
  return {
    format_version: 1,
    name: "pattern-audit",
    version: "1.2.3",
    items: [
      {
        kind: "skill",
        name: "site-check",
        repo: "github.com/example-org/skills",
        path: "skills/site-check",
        commit: "a".repeat(40),
        found_on: ["skills.sh"],
      },
      {
        kind: "tool",
        server: "site-tools",
        package: "npm:site-tools@1.2.3",
        tools: [
          {
            name: "check_page",
            fingerprint: `sha256:${"b".repeat(64)}`,
          },
        ],
      },
    ],
  };
}

function setExample(belt, path, value) {
  const tokens = path.split("/").slice(1);
  let current = belt;
  for (const token of tokens.slice(0, -1)) {
    if (token === "*") {
      const serverItem =
        current === belt.items &&
        (["server", "package", "url"].includes(tokens.at(-1)) ||
          tokens.includes("tools"));
      current = current[serverItem ? 1 : 0];
    } else {
      current = current[token];
    }
  }
  const leaf = tokens.at(-1);
  if (leaf === "*") {
    current[0] = value;
  } else {
    current[leaf] = value;
  }
}

test("every local schema pattern has a focused Ajv rejection example", () => {
  const discovered = patternFields(schema);
  assert.deepEqual(
    discovered.map(({ path }) => path).sort(),
    examples.map(({ path }) => path).sort(),
    "the audit examples must track every patterned field in the local schema",
  );

  for (const example of examples) {
    const field = discovered.find(({ path }) => path === example.path);
    assert.ok(field, `schema pattern found for ${example.path}`);
    assert.equal(
      new RegExp(field.pattern).test(example.value),
      false,
      `${example.path} sample must fail its own pattern`,
    );

    for (const [mode, validate] of Object.entries(validators)) {
      const belt = makeBelt();
      if (example.path === "/items/*/url") {
        delete belt.items[1].package;
      }
      setExample(belt, example.path, example.value);
      assert.equal(validate(belt), false, `${mode}: ${example.path}`);
      assert.ok(
        validate.errors.some(
          (error) =>
            error.instancePath === example.instancePath &&
            error.keyword === "pattern",
        ),
        `${mode}: expected pattern error at ${example.instancePath}; got ${JSON.stringify(validate.errors)}`,
      );
      assert.ok(
        validate.errors.every(
          (error) =>
            error.instancePath === example.instancePath ||
            (["required", "oneOf", "allOf"].includes(error.keyword) &&
              example.instancePath.startsWith(`${error.instancePath}/`)),
        ),
        `${mode}: rejection should isolate ${example.path}; got ${JSON.stringify(validate.errors)}`,
      );
    }
  }
});

test("optional tool origins keep the enclosing local belt valid", () => {
  const belt = makeBelt();
  delete belt.items[1].package;
  assert.equal(
    validators.local(belt),
    true,
    JSON.stringify(validators.local.errors),
  );
  assert.equal(validators.portable(belt), false);

  belt.items[1].url = "https://mcp.example.org/tools";
  assert.equal(
    validators.local(belt),
    true,
    JSON.stringify(validators.local.errors),
  );
  assert.equal(
    validators.portable(belt),
    true,
    JSON.stringify(validators.portable.errors),
  );
});
