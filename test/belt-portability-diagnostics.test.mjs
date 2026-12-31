import test from "node:test";
import assert from "node:assert/strict";
import { compareBeltPortability } from "../packages/core/src/belt-portability-diagnostics.ts";

const commit = "0123456789abcdef0123456789abcdef01234567";
const fingerprint = `sha256:${"a".repeat(64)}`;

function skill(name = "site-check") {
  return {
    kind: "skill",
    name,
    repo: "github.com/example-org/sample-skills",
    path: `skills/${name}`,
    commit,
  };
}

function server(name, origin = {}) {
  return {
    kind: "tool",
    server: name,
    ...origin,
    tools: [{ name: `${name}_tool`, fingerprint }],
  };
}

function belt(items) {
  return {
    format_version: 1,
    name: "portability-check",
    version: "1.0.0",
    items,
  };
}

function serialize(value) {
  return JSON.stringify(value, null, 2);
}

test("a locally valid addressless server is not reported as portable", () => {
  const text = serialize(belt([skill(), server("local-tools")]));
  const result = compareBeltPortability(text);

  assert.equal(result.ok, false);
  assert.equal(Object.hasOwn(result, "belt"), false);
  assert.deepEqual(result.sharedProblems, []);
  assert.deepEqual(result.localOnlyProblems, []);
  assert.deepEqual(result.portableOnlyProblems, [
    {
      line: 13,
      field: "items[1]",
      message: "Portable tool servers require an origin.",
      fix: "Add exactly one package or URL origin.",
    },
  ]);
});

test("keeps several portable-only server diagnostics in document order", () => {
  const text = serialize(
    belt([
      server("addressless-first"),
      server("addressed", { package: "npm:@example-org/tools@1.2.3" }),
      server("addressless-second"),
      server("addressless-third"),
    ]),
  );
  const result = compareBeltPortability(text);

  assert.equal(result.ok, false);
  assert.equal(Object.hasOwn(result, "belt"), false);
  assert.deepEqual(
    result.portableOnlyProblems.map(({ field, message, fix }) => ({
      field,
      message,
      fix,
    })),
    [
      {
        field: "items[0]",
        message: "Portable tool servers require an origin.",
        fix: "Add exactly one package or URL origin.",
      },
      {
        field: "items[2]",
        message: "Portable tool servers require an origin.",
        fix: "Add exactly one package or URL origin.",
      },
      {
        field: "items[3]",
        message: "Portable tool servers require an origin.",
        fix: "Add exactly one package or URL origin.",
      },
    ],
  );
  assert.ok(result.portableOnlyProblems.every((problem) => problem.line > 0));
});

test("groups shared syntax errors once and preserves their locations and fixes", () => {
  const text = [
    "format_version: 1",
    "name: broken",
    'version: "1.0.0"',
    "items:",
    "  - kind: skill",
    "    name: [unfinished",
    "",
  ].join("\n");
  const result = compareBeltPortability(text);

  assert.equal(result.ok, false);
  assert.equal(Object.hasOwn(result, "belt"), false);
  assert.deepEqual(result.sharedProblems, [
    {
      line: 6,
      field: "items[0].name",
      message: "Malformed flow collection.",
      fix: "Close every collection and separate entries with commas.",
    },
  ]);
  assert.deepEqual(result.localOnlyProblems, []);
  assert.deepEqual(result.portableOnlyProblems, []);
});

test("rechecking corrected text reports portability only after both reads succeed", () => {
  const addressless = belt([skill(), server("local-tools")]);
  const initial = compareBeltPortability(serialize(addressless));
  assert.equal(initial.ok, false);
  assert.equal(Object.hasOwn(initial, "belt"), false);

  const corrected = structuredClone(addressless);
  corrected.items[1].package = "npm:@example-org/local-tools@1.2.3";
  const final = compareBeltPortability(serialize(corrected));

  assert.equal(final.ok, true);
  assert.deepEqual(final.belt, corrected);
  assert.deepEqual(final.sharedProblems, []);
  assert.deepEqual(final.localOnlyProblems, []);
  assert.deepEqual(final.portableOnlyProblems, []);
});

test("accepts a fully portable mixed belt", () => {
  const value = belt([
    skill(),
    server("npm-tools", { package: "npm:@example-org/tools@1.2.3" }),
    server("remote-tools", { url: "https://tools.example.org/mcp" }),
  ]);
  const result = compareBeltPortability(serialize(value));

  assert.equal(result.ok, true);
  assert.deepEqual(result.belt, value);
});
