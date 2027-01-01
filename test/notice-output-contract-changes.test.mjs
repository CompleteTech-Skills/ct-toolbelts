import assert from "node:assert/strict";
import test from "node:test";
import { toolFingerprint } from "../packages/core/src/tool-fingerprint.ts";
import { toolSchemaComparisonSection } from "../packages/picker/src/notice-tool-schema-comparison.ts";

function notice(previousVersion, currentVersion, changedFields) {
  return {
    kind: "tool",
    name: "lookup",
    server: "alpha",
    previousVersion,
    currentVersion,
    changesUrl: null,
    changedFields,
    text: "lookup changed.",
  };
}

function plainText(node) {
  if (typeof node === "string") return node;
  return node.children.map(plainText).join(" ");
}

async function compare(before, after, changedFields) {
  return toolSchemaComparisonSection(
    notice(
      await toolFingerprint(before),
      await toolFingerprint(after),
      changedFields,
    ),
    before,
    after,
  );
}

test("shows output-only schema changes", async () => {
  const before = {
    name: "lookup",
    outputSchema: {
      type: "object",
      properties: { result: { type: "string" } },
    },
  };
  const after = {
    name: "lookup",
    outputSchema: {
      type: "object",
      properties: { result: { type: "string" }, count: { type: "integer" } },
      required: ["result", "count"],
    },
  };

  const text = plainText(await compare(before, after, ["outputSchema"]));
  assert.match(text, /Output changes/);
  assert.match(text, /Added: count/);
  assert.match(text, /Now required: result/);
});

test("keeps same-named input and output properties in separate sections", async () => {
  const before = {
    name: "lookup",
    inputSchema: { type: "object", properties: { id: { type: "string" } } },
    outputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
    },
  };
  const after = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
    },
    outputSchema: { type: "object", properties: { id: { type: "string" } } },
  };

  const text = plainText(
    await compare(before, after, ["inputSchema", "outputSchema"]),
  );
  assert.equal((text.match(/Input changes/g) ?? []).length, 1);
  assert.equal((text.match(/Output changes/g) ?? []).length, 1);
  assert.match(text, /Input changes.*Now required: id/);
  assert.match(text, /Output changes.*Now optional: id/);
});

test("distinguishes adding and losing an output schema", async () => {
  const absent = { name: "lookup" };
  const present = {
    name: "lookup",
    outputSchema: { type: "object", properties: { id: { type: "string" } } },
  };

  assert.match(
    plainText(await compare(absent, present, ["outputSchema"])),
    /Output schema added/,
  );
  assert.match(
    plainText(await compare(present, absent, ["outputSchema"])),
    /Output schema removed/,
  );
});

test("ignores reordered output properties and definitions", async () => {
  const before = {
    name: "lookup",
    outputSchema: {
      type: "object",
      properties: {
        first: { type: "string", title: "First" },
        second: { type: "integer" },
      },
    },
  };
  const after = {
    description: "changed independently",
    outputSchema: {
      properties: {
        second: { type: "integer" },
        first: { title: "First", type: "string" },
      },
      type: "object",
    },
    name: "lookup",
  };

  assert.match(
    plainText(await compare(before, after, ["description", "outputSchema"])),
    /Changed fields: description, outputSchema/,
  );
});

test("falls back when an output definition is missing from a changed snapshot", async () => {
  const before = {
    name: "lookup",
    outputSchema: { type: "object", properties: { id: { type: "string" } } },
  };
  const after = {
    name: "lookup",
    outputSchema: { type: "object", properties: { id: { type: "number" } } },
  };
  const previousVersion = await toolFingerprint(before);
  const currentVersion = await toolFingerprint(after);

  const text = plainText(
    await toolSchemaComparisonSection(
      notice(previousVersion, currentVersion, ["outputSchema"]),
      before,
      { name: "lookup" },
    ),
  );
  assert.match(text, /Changed fields: outputSchema/);
});

test("falls back for unsupported output schema shapes", async () => {
  const before = {
    name: "lookup",
    outputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
    },
  };
  const after = {
    name: "lookup",
    outputSchema: {
      type: "object",
      properties: { id: { type: "number" } },
      anyOf: [],
    },
  };

  assert.match(
    plainText(await compare(before, after, ["outputSchema"])),
    /Changed fields: outputSchema/,
  );
});
