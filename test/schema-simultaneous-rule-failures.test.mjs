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
const validators = {
  local: ajv.compile(schema),
  portable: ajv.compile({ $ref: `${schema.$id}#/$defs/portableBelt` }),
};

const validCommit = "0123456789abcdef0123456789abcdef01234567";
const validFingerprint = `sha256:${"a".repeat(64)}`;

function makeBelt() {
  return {
    format_version: 1,
    name: "simultaneous-rule-failures",
    version: "1.0.0",
    tasks: ["check a website", "check a website"],
    items: [
      {
        kind: "skill",
        name: "site-check",
        repo: "github.com/example-org/skills",
        path: "skills/site-check",
        commit: "not-a-commit",
      },
      {
        kind: "tool",
        server: "package-tools",
        package: "npm:@example-org/site-tools@1.2.3",
        tools: [{ name: "check_page", fingerprint: "sha256:invalid" }],
      },
      {
        kind: "tool",
        server: "local-tools",
        tools: [{ name: "inspect_page", fingerprint: validFingerprint }],
      },
    ],
  };
}

const expectedFailures = {
  commit: { instancePath: "/items/0/commit", keyword: "pattern" },
  tasks: { instancePath: "/tasks", keyword: "uniqueItems" },
  fingerprint: {
    instancePath: "/items/1/tools/0/fingerprint",
    keyword: "pattern",
  },
  address: { instancePath: "/items/2", keyword: "anyOf" },
};

function assertFailures(validator, value, failures, label) {
  assert.equal(validator(value), false, `${label}: expected rejection`);
  for (const name of failures) {
    const expected = expectedFailures[name];
    assert.ok(
      validator.errors?.some(
        (error) =>
          error.instancePath === expected.instancePath &&
          error.keyword === expected.keyword,
      ),
      `${label}: expected ${expected.keyword} at ${expected.instancePath}; got ${JSON.stringify(validator.errors)}`,
    );
  }
}

function repair(value, field) {
  if (field === "commit") value.items[0].commit = validCommit;
  if (field === "tasks") value.tasks[1] = "verify a website";
  if (field === "fingerprint") {
    value.items[1].tools[0].fingerprint = validFingerprint;
  }
}

test("independent schema failures survive repairs in different orders", async (t) => {
  for (const order of [
    ["commit", "tasks", "fingerprint"],
    ["fingerprint", "tasks", "commit"],
  ]) {
    await t.test(order.join(" then "), () => {
      const value = makeBelt();
      const initial = ["commit", "tasks", "fingerprint"];
      assertFailures(validators.local, value, initial, "local initial fixture");
      assertFailures(
        validators.portable,
        value,
        [...initial, "address"],
        "portable initial fixture",
      );

      const remaining = new Set(initial);
      for (const field of order) {
        repair(value, field);
        remaining.delete(field);
        if (remaining.size > 0) {
          assertFailures(
            validators.local,
            value,
            [...remaining],
            `local after repairing ${field}`,
          );
        } else {
          assert.equal(validators.local(value), true);
        }
        assertFailures(
          validators.portable,
          value,
          [...remaining, "address"],
          `portable after repairing ${field}`,
        );
      }

      assert.equal(validators.local(value), true);
      assertFailures(
        validators.portable,
        value,
        ["address"],
        "portable with only address missing",
      );
      value.items[2].url = "https://mcp.example.org/local-tools";
      assert.equal(validators.local(value), true);
      assert.equal(validators.portable(value), true);
    });
  }
});

test("fully valid control passes both schema entry points", () => {
  const value = makeBelt();
  value.tasks[1] = "verify a website";
  value.items[0].commit = validCommit;
  value.items[1].tools[0].fingerprint = validFingerprint;
  value.items[2].url = "https://mcp.example.org/local-tools";

  assert.equal(validators.local(value), true);
  assert.equal(validators.portable(value), true);
});
