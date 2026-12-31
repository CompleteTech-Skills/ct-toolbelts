import assert from "node:assert/strict";
import test from "node:test";
import { toolFingerprint } from "../packages/core/src/tool-fingerprint.ts";
import {
  compareToolEnumChanges,
  toolEnumChangesSection,
} from "../packages/picker/src/notice-tool-enum-changes.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";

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

async function makeNotice(before, after, changedFields) {
  return notice(
    await toolFingerprint(before),
    await toolFingerprint(after),
    changedFields,
  );
}

function plainText(node) {
  if (typeof node === "string") return node;
  return node.children.map(plainText).join(" ");
}

const input = (properties) => ({ type: "object", properties });
const tool = (properties) => ({
  name: "lookup",
  inputSchema: input(properties),
});

test("lists added and removed choices separately for each property", async () => {
  const before = tool({
    color: { type: "string", enum: ["red", "blue"] },
    mode: { type: "string", enum: ["read", "write"] },
  });
  const after = tool({
    color: { type: "string", enum: ["red", "green"] },
    mode: { type: "string", enum: ["read", "write", "audit"] },
  });
  const itemNotice = await makeNotice(before, after);
  const result = await compareToolEnumChanges(itemNotice, before, after);

  assert.equal(result.status, "detailed");
  assert.deepEqual(result.properties, [
    { name: "color", added: ["green"], removed: ["blue"] },
    { name: "mode", added: ["audit"], removed: [] },
  ]);
  const text = plainText(
    await toolEnumChangesSection(itemNotice, before, after),
  );
  assert.match(text, /color.*Added choices: "green".*Removed choices: "blue"/s);
  assert.match(text, /mode.*Added choices: "audit"/s);
  assert.match(text, /Previous version:.*current version:/s);
  assert.doesNotMatch(text, /<a|approval|visit/i);
});

test("preserves exact strings including empty, case, whitespace, and punctuation", async () => {
  const before = tool({ value: { type: "string", enum: ["", "Ready", "x!"] } });
  const after = tool({ value: { type: "string", enum: ["", "ready", "x! "] } });
  const itemNotice = await makeNotice(before, after);
  const result = await compareToolEnumChanges(itemNotice, before, after);

  assert.equal(result.status, "detailed");
  assert.deepEqual(result.properties, [
    { name: "value", added: ["ready", "x! "], removed: ["Ready", "x!"] },
  ]);
  assert.doesNotMatch(
    plainText(await toolEnumChangesSection(itemNotice, before, after)),
    /Added choices:.*""/,
  );
});

test("treats reordered equal choices as unchanged", async () => {
  const before = tool({ value: { type: "string", enum: ["a", "b", ""] } });
  const after = tool({ value: { type: "string", enum: ["", "b", "a"] } });
  const itemNotice = await makeNotice(before, after);
  const result = await compareToolEnumChanges(itemNotice, before, after);

  assert.equal(result.status, "fallback");
  assert.deepEqual(result.properties, []);
  assert.match(
    plainText(await toolEnumChangesSection(itemNotice, before, after)),
    /Changed fields: inputSchema\./,
  );
});

test("falls back when definitions do not match the notice fingerprints", async () => {
  const before = tool({ value: { type: "string", enum: ["old"] } });
  const after = tool({ value: { type: "string", enum: ["new"] } });
  const itemNotice = await makeNotice(before, after);
  const result = await compareToolEnumChanges(itemNotice, before, {
    ...after,
    description: "different",
  });

  assert.equal(result.status, "fallback");
  assert.match(
    plainText(await toolEnumChangesSection(itemNotice, before, after)),
    /Added choices: "new"/,
  );
  assert.match(
    plainText(
      await toolEnumChangesSection(itemNotice, before, {
        ...after,
        description: "different",
      }),
    ),
    /Changed fields: inputSchema\./,
  );
});

test("leaves unsupported and unchanged choices to the original comparison", async () => {
  const before = tool({
    stable: { type: "string", enum: ["one", "two"] },
    changed: { type: "string", enum: ["a"] },
  });
  const reordered = tool({
    stable: { type: "string", enum: ["two", "one"] },
    changed: { type: "string", enum: ["b"] },
  });
  const itemNotice = await makeNotice(before, reordered);
  const result = await compareToolEnumChanges(itemNotice, before, reordered);
  assert.equal(result.status, "detailed");
  assert.deepEqual(result.properties, [
    { name: "changed", added: ["b"], removed: ["a"] },
  ]);

  const malformed = tool({ changed: { type: "string", enum: ["b", 2] } });
  const malformedNotice = await makeNotice(before, malformed);
  const fallback = await compareToolEnumChanges(
    malformedNotice,
    before,
    malformed,
  );
  assert.equal(fallback.status, "fallback");
  assert.match(
    plainText(await toolEnumChangesSection(malformedNotice, before, malformed)),
    /Changed fields: inputSchema\./,
  );
});

test("escapes bidi controls in rendered property names and choice values", async () => {
  const unsafeProperty = `mode\u202evalue`;
  const unsafeChoice = `\u202egnp.exe`;
  const before = tool({ [unsafeProperty]: { type: "string", enum: ["safe"] } });
  const after = tool({
    [unsafeProperty]: { type: "string", enum: ["safe", unsafeChoice] },
  });
  const itemNotice = await makeNotice(before, after);

  const result = await compareToolEnumChanges(itemNotice, before, after);
  assert.deepEqual(result.properties, [
    { name: unsafeProperty, added: [unsafeChoice], removed: [] },
  ]);

  const page = renderPage({
    title: "Review",
    body: [await toolEnumChangesSection(itemNotice, before, after)],
    announcement: null,
  });
  assert.equal(page.includes("\u202e"), false);
  assert.match(page, /mode\\u202evalue/);
  assert.match(page, /\\u202egnp\.exe/);
});
