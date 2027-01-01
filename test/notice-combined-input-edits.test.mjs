import assert from "node:assert/strict";
import test from "node:test";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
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
  assert.doesNotMatch(text(section), /Changed fields:/);
  assert.equal((rendered.match(/Compare versions/g) ?? []).length, 1);
  assert.equal((rendered.match(/href=/g) ?? []).length, 1);
});

test("retains enum detail when a different numeric comparison is unsupported", async () => {
  const before = definition({
    count: { type: "integer", minimum: 1 },
    value: { type: "integer", minimum: 1 },
    mode: { type: "string", enum: ["old"] },
  });
  const after = definition({
    count: { type: "integer", minimum: 2 },
    value: { type: "number", minimum: 2 },
    mode: { type: "string", enum: ["new"] },
  });
  const itemNotice = await notice(before, after);
  const section = await noticeCombinedInputEditsSection(
    {
      ...itemNotice,
      text: "lookup on server alpha changed from versions. Changed fields: inputSchema.",
    },
    before,
    after,
  );
  assert.match(text(section), /Added choices: "new"/);
  assert.match(
    text(section),
    /count: minimum 1 \(inclusive\) -> 2 \(inclusive\)/,
  );
  assert.match(text(section), /Changed fields: inputSchema\./);
  assert.doesNotMatch(text(section), /value: minimum/);
});

test("warns when bounded numeric properties are added or removed alongside supported edits", async () => {
  for (const type of ["number", "integer"]) {
    for (const bound of [
      "minimum",
      "maximum",
      "exclusiveMinimum",
      "exclusiveMaximum",
    ]) {
      for (const direction of ["added", "removed"]) {
        const extra = { type, [bound]: 10 };
        const before = definition({
          count: { type: "integer", minimum: 1 },
          mode: { type: "string", enum: ["old"] },
          ...(direction === "removed" ? { extra } : {}),
        });
        const after = definition({
          count: { type: "integer", minimum: 2 },
          mode: { type: "string", enum: ["new"] },
          ...(direction === "added" ? { extra } : {}),
        });
        const itemNotice = await notice(before, after);
        const section = await noticeCombinedInputEditsSection(
          { ...itemNotice, text: "Changed fields: inputSchema." },
          before,
          after,
        );
        assert.match(
          text(section),
          /count: minimum 1 \(inclusive\) -> 2 \(inclusive\)/,
        );
        assert.match(text(section), /Added choices: "new"/);
        assert.match(
          text(section),
          /Changed fields: inputSchema\./,
          `${direction} ${type} ${bound}`,
        );
      }
    }
  }
});

test("keeps createUpdateNotice identity and versions to one display", async () => {
  const before = definition({ mode: { type: "string", enum: ["old"] } });
  const after = definition({ mode: { type: "string", enum: ["new"] } });
  const itemNotice = createUpdateNotice(
    {
      outcome: "soft-warning",
      reason: "An approved item changed",
      requiresHumanApproval: false,
    },
    {
      kind: "tool",
      name: "lookup",
      server: "alpha",
      previousFingerprint: await toolFingerprint(before),
      currentFingerprint: await toolFingerprint(after),
      changedFields: ["inputSchema"],
    },
  );
  assert.ok(itemNotice);
  const rendered = renderNodes([
    await noticeCombinedInputEditsSection(itemNotice, before, after),
  ]);
  assert.equal((rendered.match(/lookup on server alpha/g) ?? []).length, 1);
  assert.equal((rendered.match(/Previous version:/g) ?? []).length, 1);
  assert.equal((rendered.match(/current version:/g) ?? []).length, 1);
  assert.match(rendered, /Changed fields: inputSchema\./);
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

test("warns when mixed details omit definition or schema changes", async () => {
  const base = {
    count: { type: "integer", minimum: 1 },
    mode: { type: "string", enum: ["a"] },
  };
  const updated = {
    count: { type: "integer", minimum: 2 },
    mode: { type: "string", enum: ["b"] },
  };
  const cases = [
    [
      definition(base),
      {
        ...definition({ ...updated, token: { type: "string" } }),
        inputSchema: {
          ...definition({ ...updated, token: { type: "string" } }).inputSchema,
          required: ["token"],
        },
      },
      ["inputSchema"],
    ],
    [
      {
        ...definition(base),
        inputSchema: { ...definition(base).inputSchema, required: [] },
      },
      {
        ...definition(updated),
        inputSchema: { ...definition(updated).inputSchema, required: ["mode"] },
      },
      ["inputSchema"],
    ],
    [
      definition({ ...base, extra: { type: "string", maxLength: 5 } }),
      definition({ ...updated, extra: { type: "string", maxLength: 5000 } }),
      ["inputSchema"],
    ],
    [
      definition({ ...base, extra: { type: "string" } }),
      definition({ ...updated, extra: { type: "boolean" } }),
      ["inputSchema"],
    ],
    [
      { ...definition(base), description: "Read" },
      { ...definition(updated), description: "Read and delete" },
      ["description", "inputSchema"],
    ],
    [
      definition({ ...base, n: { type: ["integer", "null"], minimum: 1 } }),
      definition({ ...updated, n: { type: ["integer", "null"], minimum: 50 } }),
      ["inputSchema"],
    ],
    [
      definition({ ...base, n: { minimum: 1 } }),
      definition({ ...updated, n: { minimum: 50 } }),
      ["inputSchema"],
    ],
    [
      definition({ ...base, n: { type: "integer", minimum: 1 } }),
      definition({
        ...updated,
        n: { type: "integer", minimum: 1, exclusiveMinimum: false },
      }),
      ["inputSchema"],
    ],
  ];
  for (const [before, after, changedFields] of cases) {
    const itemNotice = { ...(await notice(before, after)), changedFields };
    const section = await noticeCombinedInputEditsSection(
      itemNotice,
      before,
      after,
    );
    assert.match(text(section), /count: minimum 1/);
    assert.match(text(section), /Added choices: "b"/);
    assert.match(
      text(section),
      new RegExp(`Changed fields: ${changedFields.join(", ")}\\.`),
    );
  }
});
