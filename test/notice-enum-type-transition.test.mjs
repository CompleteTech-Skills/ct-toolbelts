import assert from "node:assert/strict";
import test from "node:test";
import { toolFingerprint } from "../packages/core/src/tool-fingerprint.ts";
import {
  compareToolEnumChanges,
  toolEnumChangesSection,
} from "../packages/picker/src/notice-tool-enum-changes.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function notice(
  previousVersion,
  currentVersion,
  {
    name = "configure",
    server = "alpha",
    changedFields = ["inputSchema"],
    changesUrl = "https://example.org/tools/configure/compare/v1...v2",
  } = {},
) {
  return {
    kind: "tool",
    name,
    server,
    previousVersion,
    currentVersion,
    changesUrl,
    changedFields,
    text: `${name} changed.`,
  };
}

async function makeNotice(before, after, options) {
  return notice(
    await toolFingerprint(before),
    await toolFingerprint(after),
    options,
  );
}

function plainText(node) {
  if (typeof node === "string") return node;
  return node.children.map(plainText).join(" ");
}

const tool = (properties, name = "configure") => ({
  name,
  inputSchema: { type: "object", properties },
});

test("distinguishes string digits from numeric choices and preserves notice metadata", async () => {
  const before = tool({
    level: { type: "string", enum: ["1", "2"] },
    flag: { type: "string", enum: ["true", "false"] },
  });
  const after = tool({
    level: { type: "number", enum: [1, 2] },
    flag: { type: "boolean", enum: [true, false] },
  });
  const itemNotice = await makeNotice(before, after);
  const result = await compareToolEnumChanges(itemNotice, before, after);

  assert.equal(result.status, "detailed");
  assert.equal(result.name, "configure");
  assert.equal(result.server, "alpha");
  assert.equal(result.previousVersion, itemNotice.previousVersion);
  assert.equal(result.currentVersion, itemNotice.currentVersion);
  assert.equal(result.changesUrl, itemNotice.changesUrl);
  assert.deepEqual(result.properties, [
    { name: "flag", added: [true, false], removed: ["true", "false"] },
    { name: "level", added: [1, 2], removed: ["1", "2"] },
  ]);

  const section = await toolEnumChangesSection(itemNotice, before, after);
  const text = plainText(section);
  assert.match(text, /tool: configure on server alpha/);
  assert.match(text, new RegExp(itemNotice.previousVersion));
  assert.match(text, new RegExp(itemNotice.currentVersion));
  assert.match(
    text,
    /flag.*Added choices: true \(boolean\), false \(boolean\)\..*Removed choices: "true" \(string\), "false" \(string\)\./s,
  );
  assert.match(
    text,
    /level.*Added choices: 1 \(number\), 2 \(number\)\..*Removed choices: "1" \(string\), "2" \(string\)\./s,
  );

  const html = renderNodes([section]);
  assert.match(
    html,
    /<a href="https:\/\/example\.org\/tools\/configure\/compare\/v1\.\.\.v2"[^>]*>Compare versions<\/a>/,
  );
});

test("reports removed zero and false values accurately", async () => {
  const before = tool({
    retries: { type: "integer", enum: [0, 1, 2] },
    enabled: { type: "boolean", enum: [true, false] },
  });
  const after = tool({
    retries: { type: "integer", enum: [1, 2] },
    enabled: { type: "boolean", enum: [true] },
  });
  const itemNotice = await makeNotice(before, after);
  const result = await compareToolEnumChanges(itemNotice, before, after);

  assert.equal(result.status, "detailed");
  assert.deepEqual(result.properties, [
    { name: "enabled", added: [], removed: [false] },
    { name: "retries", added: [], removed: [0] },
  ]);

  const text = plainText(
    await toolEnumChangesSection(itemNotice, before, after),
  );
  assert.match(text, /enabled.*Removed choices: false \(boolean\)\./s);
  assert.match(text, /retries.*Removed choices: 0 \(number\)\./s);
});

test("treats reordered numeric and boolean choices as unchanged", async () => {
  const before = tool({
    ratio: { type: "number", enum: [0, 0.5, 1] },
    toggle: { type: "boolean", enum: [true, false] },
  });
  const after = tool({
    ratio: { type: "number", enum: [1, 0, 0.5] },
    toggle: { type: "boolean", enum: [false, true] },
  });
  const itemNotice = await makeNotice(before, after);
  const result = await compareToolEnumChanges(itemNotice, before, after);

  assert.equal(result.status, "fallback");
  assert.deepEqual(result.properties, []);
  const text = plainText(
    await toolEnumChangesSection(itemNotice, before, after),
  );
  assert.match(text, /Changed fields: inputSchema\./);
  assert.match(text, new RegExp(itemNotice.previousVersion));
  assert.match(text, new RegExp(itemNotice.currentVersion));
});

test("handles concurrent string, numeric, and boolean changes while ignoring reordered unchanged choices", async () => {
  const before = tool({
    mode: { type: "string", enum: ["read", "write"] },
    stableNumber: { type: "number", enum: [1, 2] },
    stableBool: { type: "boolean", enum: [false, true] },
    priority: { type: "integer", enum: [0, 1] },
    strict: { type: "boolean", enum: [true, false] },
  });
  const after = tool({
    mode: { type: "string", enum: ["read", "audit"] },
    stableNumber: { type: "number", enum: [2, 1] },
    stableBool: { type: "boolean", enum: [true, false] },
    priority: { type: "integer", enum: [1, 2] },
    strict: { type: "boolean", enum: [true] },
  });
  const itemNotice = await makeNotice(before, after);
  const result = await compareToolEnumChanges(itemNotice, before, after);

  assert.equal(result.status, "detailed");
  assert.deepEqual(result.properties, [
    { name: "mode", added: ["audit"], removed: ["write"] },
    { name: "priority", added: [2], removed: [0] },
    { name: "strict", added: [], removed: [false] },
  ]);

  const text = plainText(
    await toolEnumChangesSection(itemNotice, before, after),
  );
  assert.match(
    text,
    /mode.*Added choices: "audit" \(string\)\..*Removed choices: "write" \(string\)\./s,
  );
  assert.match(
    text,
    /priority.*Added choices: 2 \(number\)\..*Removed choices: 0 \(number\)\./s,
  );
  assert.match(text, /strict.*Removed choices: false \(boolean\)\./s);
  assert.doesNotMatch(text, /stableNumber|stableBool/);
});

test("falls back when a definition does not match the notice fingerprints or identity", async () => {
  const before = tool({ level: { type: "string", enum: ["0"] } });
  const after = tool({ level: { type: "number", enum: [0] } });
  const itemNotice = await makeNotice(before, after);

  const mismatchedAfter = { ...after, description: "tampered" };
  const result = await compareToolEnumChanges(
    itemNotice,
    before,
    mismatchedAfter,
  );
  assert.equal(result.status, "fallback");
  assert.deepEqual(result.properties, []);
  assert.equal(result.previousVersion, itemNotice.previousVersion);
  assert.equal(result.currentVersion, itemNotice.currentVersion);
  assert.equal(result.changesUrl, itemNotice.changesUrl);

  const section = await toolEnumChangesSection(
    itemNotice,
    before,
    mismatchedAfter,
  );
  const text = plainText(section);
  assert.match(text, /tool: configure on server alpha/);
  assert.match(text, /Changed fields: inputSchema\./);
  assert.match(
    renderNodes([section]),
    /<a href="https:\/\/example\.org\/tools\/configure\/compare\/v1\.\.\.v2"[^>]*>Compare versions<\/a>/,
  );

  const missingResult = await compareToolEnumChanges(itemNotice, before, null);
  assert.equal(missingResult.status, "fallback");
});

test("falls back for complex, inconsistent, duplicate, or untyped scalar enum definitions", async () => {
  const base = tool({ value: { type: "number", enum: [1, 2] } });
  const invalidCases = [
    tool({ value: { type: "number", enum: [1, "1"] } }),
    tool({ value: { type: "boolean", enum: [true, 0] } }),
    tool({ value: { type: "integer", enum: [1, 1.5] } }),
    tool({ value: { type: "number", enum: [1, 1.0] } }),
    tool({ value: { type: "number", enum: [0, -0] } }),
    tool({ value: { type: "number", enum: [1, 2], default: 1 } }),
    tool({ value: { enum: [1, 2] } }),
    tool({ value: { anyOf: [{ const: 1 }, { const: 2 }] } }),
  ];

  for (const candidate of invalidCases) {
    const itemNotice = await makeNotice(base, candidate);
    const result = await compareToolEnumChanges(itemNotice, base, candidate);
    assert.equal(result.status, "fallback");
    assert.deepEqual(result.properties, []);
  }
});

test("falls back when number and integer schemas keep the same numeric choices", async () => {
  const before = tool({ count: { type: "number", enum: [1, 2] } });
  const after = tool({ count: { type: "integer", enum: [1, 2] } });
  const itemNotice = await makeNotice(before, after);
  const result = await compareToolEnumChanges(itemNotice, before, after);

  assert.equal(result.status, "fallback");
  assert.deepEqual(result.properties, []);
});

test("keeps numeric zero visually distinct from boolean false", async () => {
  const before = tool({ flag: { type: "number", enum: [0] } });
  const after = tool({ flag: { type: "boolean", enum: [false] } });
  const itemNotice = await makeNotice(before, after);
  const result = await compareToolEnumChanges(itemNotice, before, after);

  assert.equal(result.status, "detailed");
  assert.deepEqual(result.properties, [
    { name: "flag", added: [false], removed: [0] },
  ]);
  const text = plainText(
    await toolEnumChangesSection(itemNotice, before, after),
  );
  assert.match(text, /Added choices: false \(boolean\)\./);
  assert.match(text, /Removed choices: 0 \(number\)\./);
});
