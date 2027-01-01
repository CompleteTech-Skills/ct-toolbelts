import assert from "node:assert/strict";
import test from "node:test";
import { toolFingerprint } from "../packages/core/src/tool-fingerprint.ts";
import { toolSchemaComparisonSection } from "../packages/picker/src/notice-tool-schema-comparison.ts";

function notice(
  previousVersion,
  currentVersion,
  changedFields = ["inputSchema"],
) {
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

async function compare(before, after, changedFields = ["inputSchema"]) {
  const previousVersion = await toolFingerprint(before);
  const currentVersion = await toolFingerprint(after);
  return toolSchemaComparisonSection(
    notice(previousVersion, currentVersion, changedFields),
    before,
    after,
  );
}

test("shows optional becoming required and changed property definitions", async () => {
  const before = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" }, limit: { type: "integer" } },
    },
  };
  const after = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", minLength: 2 },
        limit: { type: "integer" },
      },
      required: ["id"],
    },
  };
  const text = plainText(await compare(before, after));
  assert.match(text, /Now required: id/);
  assert.match(text, /Changed definition: id/);
  assert.doesNotMatch(text, /compatible/i);
});

test("shows renamed inputs as an addition and a removal", async () => {
  const before = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: { old_name: { type: "string" } },
    },
  };
  const after = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: { new_name: { type: "string" } },
    },
  };
  const text = plainText(await compare(before, after));
  assert.match(text, /Added: new_name/);
  assert.match(text, /Removed: old_name/);
});

test("ignores reordered object keys and falls back for unchanged inputs with a description edit", async () => {
  const before = {
    name: "lookup",
    description: "before",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", title: "ID" } },
    },
  };
  const after = {
    inputSchema: {
      properties: { id: { title: "ID", type: "string" } },
      type: "object",
    },
    description: "after",
    name: "lookup",
  };
  const text = plainText(await compare(before, after, ["description"]));
  assert.match(text, /Changed fields: description/);
  assert.doesNotMatch(text, /Added:|Removed:|definition:/);
});

test("falls back when either snapshot does not match its notice fingerprint", async () => {
  const before = {
    name: "lookup",
    inputSchema: { type: "object", properties: { id: { type: "string" } } },
  };
  const after = {
    name: "lookup",
    inputSchema: { type: "object", properties: { id: { type: "number" } } },
  };
  const previousVersion = await toolFingerprint(before);
  const currentVersion = await toolFingerprint(after);
  const wrongAfter = {
    ...after,
    inputSchema: { type: "object", properties: { other: { type: "boolean" } } },
  };
  for (const [wrongBefore, suppliedAfter] of [
    [before, wrongAfter],
    [wrongAfter, after],
  ]) {
    const section = await toolSchemaComparisonSection(
      notice(previousVersion, currentVersion),
      wrongBefore,
      suppliedAfter,
    );
    assert.match(plainText(section), /Changed fields: inputSchema/);
  }
});

test("falls back for unsupported schema shapes", async () => {
  const before = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      allOf: [],
    },
  };
  const after = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: { id: { type: "number" } },
      allOf: [],
    },
  };
  const text = plainText(await compare(before, after));
  assert.match(text, /Changed fields: inputSchema/);
});
