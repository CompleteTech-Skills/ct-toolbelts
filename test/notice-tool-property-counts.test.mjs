import assert from "node:assert/strict";
import test from "node:test";
import { toolFingerprint } from "../packages/core/src/tool-fingerprint.ts";
import {
  compareToolPropertyCountChanges,
  toolPropertyCountChangesSection,
} from "../packages/picker/src/notice-tool-property-counts.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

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
    changesUrl: "https://example.test/compare/old...new",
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

const tool = (inputSchema) => ({ name: "lookup", inputSchema });
const input = (properties = {}, extra = {}) => ({
  type: "object",
  properties,
  ...extra,
});

test("compares minProperties and maxProperties separately, including zero and omission", async () => {
  const before = tool(input({}, { minProperties: 0, maxProperties: 8 }));
  const after = tool(input({}, { minProperties: 2 }));
  const itemNotice = await makeNotice(before, after);
  const result = await compareToolPropertyCountChanges(
    itemNotice,
    before,
    after,
  );

  assert.equal(result.status, "detailed");
  assert.deepEqual(result.limits, [
    { name: "minProperties", previous: 0, current: 2 },
    { name: "maxProperties", previous: 8, current: null },
  ]);
  const text = plainText(
    await toolPropertyCountChangesSection(itemNotice, before, after),
  );
  assert.match(text, /minimum property count 0 -> 2/);
  assert.match(text, /maximum property count 8 -> none/);
  assert.match(text, /lookup on server alpha/);
  assert.match(text, /Previous version:.*Current version:/s);
  assert.match(text, /Compare versions/);
});

test("handles opposite direction changes and reverses them when comparison is reversed", async () => {
  const before = tool(input({}, { minProperties: 1, maxProperties: 9 }));
  const after = tool(input({}, { minProperties: 3, maxProperties: 5 }));
  const forwardNotice = await makeNotice(before, after);
  const forward = await compareToolPropertyCountChanges(
    forwardNotice,
    before,
    after,
  );
  assert.deepEqual(forward.limits, [
    { name: "minProperties", previous: 1, current: 3 },
    { name: "maxProperties", previous: 9, current: 5 },
  ]);

  const reverseNotice = await makeNotice(after, before);
  const reverse = await compareToolPropertyCountChanges(
    reverseNotice,
    after,
    before,
  );
  assert.deepEqual(reverse.limits, [
    { name: "minProperties", previous: 3, current: 1 },
    { name: "maxProperties", previous: 5, current: 9 },
  ]);
});

test("ignores property order and required field edits while reporting count limits", async () => {
  const before = tool(
    input(
      { alpha: { type: "string" }, beta: { type: "string" } },
      {
        minProperties: 1,
      },
    ),
  );
  const after = tool(
    input(
      { beta: { type: "string" }, alpha: { type: "string" } },
      {
        minProperties: 2,
        required: ["alpha"],
      },
    ),
  );
  const itemNotice = await makeNotice(before, after);
  const result = await compareToolPropertyCountChanges(
    itemNotice,
    before,
    after,
  );
  assert.equal(result.status, "detailed");
  assert.deepEqual(result.limits, [
    { name: "minProperties", previous: 1, current: 2 },
  ]);
});

test("falls back for unchanged limits and does not confuse other numeric constraints", async () => {
  const before = tool(
    input(
      {
        text: { type: "string", minLength: 1, maxLength: 8 },
        values: { type: "array", minItems: 1, maxItems: 8 },
        amount: { type: "number", minimum: 1, maximum: 8 },
      },
      { minProperties: 2, maxProperties: 4 },
    ),
  );
  const after = tool(
    input(
      {
        amount: { type: "number", maximum: 9, minimum: 1 },
        values: { type: "array", maxItems: 8, minItems: 1 },
        text: { type: "string", maxLength: 8, minLength: 1 },
      },
      { maxProperties: 4, minProperties: 2 },
    ),
  );
  const itemNotice = await makeNotice(before, after);
  const result = await compareToolPropertyCountChanges(
    itemNotice,
    before,
    after,
  );
  assert.equal(result.status, "fallback");
  assert.deepEqual(result.limits, []);
});

test("uses generic wording for incomplete, mismatched, or unsupported evidence", async () => {
  const before = tool(input({}, { minProperties: 1 }));
  const after = tool(input({}, { minProperties: 2 }));
  const itemNotice = await makeNotice(before, after);
  assert.equal(
    (
      await compareToolPropertyCountChanges(itemNotice, before, {
        ...after,
        description: "mismatch",
      })
    ).status,
    "fallback",
  );
  assert.equal(
    (await compareToolPropertyCountChanges(itemNotice, before, null)).status,
    "fallback",
  );
  const unsupported = tool(
    input({}, { minProperties: 2, additionalProperties: false }),
  );
  const unsupportedNotice = await makeNotice(before, unsupported);
  assert.equal(
    (
      await compareToolPropertyCountChanges(
        unsupportedNotice,
        before,
        unsupported,
      )
    ).status,
    "fallback",
  );
  const withoutServer = { ...itemNotice, server: null };
  const section = await toolPropertyCountChangesSection(
    withoutServer,
    before,
    after,
  );
  assert.doesNotMatch(plainText(section), /on server/);
  assert.match(plainText(section), /Previous version:.*Current version:/s);
});

test("renders generic notice details when inputSchema was not reported changed", async () => {
  const before = tool(input({}, { minProperties: 1 }));
  const after = tool(input({}, { minProperties: 2 }));
  const itemNotice = await makeNotice(before, after, ["description"]);
  const section = await toolPropertyCountChangesSection(
    itemNotice,
    before,
    after,
  );
  const text = plainText(section);
  assert.match(text, /Changed fields: description/);
  const page = renderPage({
    title: "Review",
    body: [section],
    announcement: null,
  });
  assert.match(page, /Compare versions/);
});
