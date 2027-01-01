import assert from "node:assert/strict";
import test from "node:test";
import { toolFingerprint } from "../packages/core/src/tool-fingerprint.ts";
import { noticeCombinedInputEditsSection } from "../packages/picker/src/notice-combined-input-edits.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function definition(properties) {
  return { name: "lookup", inputSchema: { type: "object", properties } };
}

async function notice(before, after, changesUrl = "https://example.test/diff") {
  return {
    kind: "tool",
    name: "lookup",
    server: "alpha",
    previousVersion: await toolFingerprint(before),
    currentVersion: await toolFingerprint(after),
    changesUrl,
    changedFields: ["inputSchema"],
    text: "lookup changed.",
  };
}

const text = (node) =>
  typeof node === "string" ? node : node.children.map(text).join(" ");

test("combines numeric bounds and string choices under one update header", async () => {
  const before = definition({
    count: { type: "integer", minimum: 1 },
    mode: { type: "string", enum: ["read", "write"] },
  });
  const after = definition({
    count: { type: "integer", minimum: 2 },
    mode: { type: "string", enum: ["read", "audit"] },
  });
  const section = await noticeCombinedInputEditsSection(
    await notice(before, after),
    before,
    after,
  );
  const rendered = renderNodes([section]);
  assert.match(text(section), /lookup on server alpha/);
  assert.match(text(section), /Previous version:.*current version:/s);
  assert.match(
    text(section),
    /count: minimum 1 \(inclusive\) -> 2 \(inclusive\)/,
  );
  assert.match(text(section), /Added choices: "audit"/);
  assert.match(text(section), /Removed choices: "write"/);
  assert.equal((rendered.match(/Compare versions/g) ?? []).length, 1);
  assert.equal((rendered.match(/href=/g) ?? []).length, 1);
});

test("retains enum detail when a different numeric comparison is unsupported", async () => {
  const before = definition({
    value: { type: "integer", minimum: 1 },
    mode: { type: "string", enum: ["old"] },
  });
  const after = definition({
    value: { type: "number", minimum: 2 },
    mode: { type: "string", enum: ["new"] },
  });
  const section = await noticeCombinedInputEditsSection(
    await notice(before, after),
    before,
    after,
  );
  assert.match(text(section), /Added choices: "new"/);
  assert.doesNotMatch(text(section), /value: minimum/);
});

test("uses fallback for reversed and fingerprint-mismatched definitions", async () => {
  const before = definition({
    count: { type: "integer", minimum: 1 },
    mode: { type: "string", enum: ["old"] },
  });
  const after = definition({
    count: { type: "integer", minimum: 2 },
    mode: { type: "string", enum: ["new"] },
  });
  const itemNotice = await notice(before, after);
  const reversed = await noticeCombinedInputEditsSection(
    itemNotice,
    after,
    before,
  );
  assert.match(text(reversed), /lookup changed\./);
  assert.doesNotMatch(text(reversed), /minimum 1|Added choices/);

  const mismatched = await noticeCombinedInputEditsSection(
    itemNotice,
    before,
    definition({ count: { type: "integer", minimum: 50 } }),
  );
  assert.match(text(mismatched), /lookup changed\./);
  assert.doesNotMatch(text(mismatched), /minimum 1|Added choices/);
});

test("renders without a comparison link when none is supplied", async () => {
  const before = definition({ mode: { type: "string", enum: ["old"] } });
  const after = definition({ mode: { type: "string", enum: ["new"] } });
  const section = await noticeCombinedInputEditsSection(
    await notice(before, after, null),
    before,
    after,
  );
  assert.match(text(section), /Added choices: "new"/);
  assert.doesNotMatch(renderNodes([section]), /href=/);
});
