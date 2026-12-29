import assert from "node:assert/strict";
import test from "node:test";
import { toolFingerprint } from "../packages/core/src/tool-fingerprint.ts";

test("uses the RFC 8785 number and string serialization bytes", async () => {
  const definition = {
    name: "vector",
    inputSchema: {
      numbers: [333333333.33333329, 1e30, 4.5, 2e-3, 1e-27],
      text: '\u000f\n"\\',
    },
  };
  assert.equal(
    await toolFingerprint(definition),
    "sha256:2204d12f7e3ddaca9eab88402cde48eb4f0076310efa277700c8b6ba20599764",
  );
});

test("sorts nested object keys by UTF-16 code units and keeps array order", async () => {
  const left = {
    name: "x",
    inputSchema: {
      "\uE000": 1,
      "😀": 2,
      nested: { b: 2, a: 1 },
      list: ["b", "a"],
    },
  };
  const right = {
    inputSchema: {
      list: ["b", "a"],
      nested: { a: 1, b: 2 },
      "😀": 2,
      "\uE000": 1,
    },
    name: "x",
  };
  assert.equal(await toolFingerprint(left), await toolFingerprint(right));
  assert.equal(
    await toolFingerprint(left),
    "sha256:37db8ba231e43b14d6b1ee84882f5b10bfc52f3eb44af3b8c90e147601e03fa5",
  );
  assert.notEqual(
    await toolFingerprint(left),
    await toolFingerprint({
      ...left,
      inputSchema: { ...left.inputSchema, list: ["a", "b"] },
    }),
  );
});

test("omits absent fields, preserves explicit empty values, and ignores unrelated fields", async () => {
  const minimal = await toolFingerprint({ name: "x", unrelated: "ignored" });
  assert.equal(
    minimal,
    await toolFingerprint({ name: "x", unrelated: { changed: true } }),
  );
  assert.notEqual(
    minimal,
    await toolFingerprint({ name: "x", description: "" }),
  );
  assert.notEqual(
    minimal,
    await toolFingerprint({ name: "x", inputSchema: {} }),
  );
  assert.notEqual(
    minimal,
    await toolFingerprint({ name: "x", outputSchema: [] }),
  );
});

test("treats undefined top-level fields as absent, but preserves null", async () => {
  const minimal = await toolFingerprint({ name: "x" });
  assert.equal(
    await toolFingerprint({
      name: "x",
      description: undefined,
      inputSchema: undefined,
      outputSchema: undefined,
      annotations: undefined,
    }),
    minimal,
  );
  assert.equal(
    await toolFingerprint({ name: undefined }),
    await toolFingerprint({}),
  );
  assert.notEqual(
    await toolFingerprint({ name: "x", description: null }),
    minimal,
  );
});

test("each selected field independently affects the fingerprint", async () => {
  const base = {
    name: "n",
    description: "d",
    inputSchema: { type: "object" },
    outputSchema: { type: "string" },
    annotations: { title: "T" },
  };
  const original = await toolFingerprint(base);
  for (const field of Object.keys(base)) {
    const changed = {
      ...base,
      [field]:
        field === "inputSchema" ||
        field === "outputSchema" ||
        field === "annotations"
          ? { changed: true }
          : `${base[field]} changed`,
    };
    assert.notEqual(
      await toolFingerprint(changed),
      original,
      `${field} should affect the fingerprint`,
    );
  }
});

test("rejects non-JSON values, non-finite numbers and lone surrogates", async () => {
  for (const inputSchema of [
    NaN,
    Infinity,
    -Infinity,
    { type: undefined },
    [undefined],
    1n,
    "\ud800",
    { "\udfff": true },
  ]) {
    await assert.rejects(toolFingerprint({ name: "x", inputSchema }));
  }
  const cyclic = {};
  cyclic.self = cyclic;
  await assert.rejects(toolFingerprint({ name: "x", inputSchema: cyclic }));
  await assert.rejects(toolFingerprint(null));
});
