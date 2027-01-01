import assert from "node:assert/strict";
import test from "node:test";
import { toolFingerprint } from "../packages/core/src/tool-fingerprint.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  compareToolDefaultChanges,
  toolDefaultChangesSection,
} from "../packages/picker/src/notice-tool-default-changes.ts";

const soft = { outcome: "soft-warning" };
const denied = { outcome: "approval-required" };

async function fixture(
  before,
  after,
  {
    server = "alpha",
    changedFields = ["inputSchema"],
    url = "https://example.test/compare",
  } = {},
) {
  return {
    before,
    after,
    notice: {
      kind: "tool",
      name: before.name,
      server,
      previousVersion: await toolFingerprint(before),
      currentVersion: await toolFingerprint(after),
      changesUrl: url,
      changedFields,
      text: "Tool updated.",
    },
  };
}

function text(node) {
  if (typeof node === "string") return node;
  return node.children.map(text).join(" ");
}

test("pairs nested defaults by full schema location and distinguishes absent from false, zero, empty, and null", async () => {
  const before = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        left: {
          type: "object",
          properties: { value: { default: false }, gone: { default: "old" } },
        },
        right: { type: "object", properties: { value: { default: 0 } } },
        empty: { default: "" },
        nullable: { default: null },
      },
    },
  };
  const after = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        left: {
          type: "object",
          properties: { value: { default: true }, fresh: { default: "new" } },
        },
        right: { type: "object", properties: { value: { default: 0 } } },
        empty: { type: "string" },
        nullable: { default: null },
      },
    },
  };
  const { notice } = await fixture(before, after);
  const result = await compareToolDefaultChanges(soft, notice, before, after);
  assert.equal(result.status, "detailed");
  assert.deepEqual(
    result.changes.map(({ path, kind }) => [path, kind]),
    [
      ["/inputSchema/properties/empty", "removed"],
      ["/inputSchema/properties/left/properties/fresh", "added"],
      ["/inputSchema/properties/left/properties/gone", "removed"],
      ["/inputSchema/properties/left/properties/value", "replaced"],
    ],
  );
  assert.equal(
    result.changes.find(({ kind }) => kind === "added").current,
    "new",
  );
  assert.equal(
    result.changes.find(({ path }) => path.endsWith("/gone")).previous,
    "old",
  );
  assert.equal(
    result.changes.find(({ path }) => path.endsWith("/value")).previous,
    false,
  );
  assert.equal(
    result.changes.find(({ path }) => path.endsWith("/value")).current,
    true,
  );
  assert.equal(
    result.changes.find(({ path }) => path.endsWith("/empty")).previous,
    "",
  );
  assert.ok(
    !result.changes.some(
      ({ path }) =>
        path.endsWith("/right/properties/value") || path.endsWith("/nullable"),
    ),
  );
});

test("canonicalizes object key order while preserving ordered default arrays", async () => {
  const before = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        config: { default: { a: 1, b: ["first", "second"] } },
        order: { default: ["first", "second"] },
      },
    },
  };
  const after = {
    name: "lookup",
    inputSchema: {
      properties: {
        order: { default: ["second", "first"] },
        config: { default: { b: ["first", "second"], a: 1 } },
      },
      type: "object",
    },
  };
  const { notice } = await fixture(before, after);
  const result = await compareToolDefaultChanges(soft, notice, before, after);
  assert.deepEqual(
    result.changes.map(({ path, kind }) => [path, kind]),
    [["/inputSchema/properties/order", "replaced"]],
  );
});

test("description-only edits stay in the existing comparison fallback", async () => {
  const before = {
    name: "lookup",
    description: "before",
    inputSchema: { type: "object", properties: { x: { default: 1 } } },
  };
  const after = {
    name: "lookup",
    description: "after",
    inputSchema: { type: "object", properties: { x: { default: 1 } } },
  };
  const { notice } = await fixture(before, after, {
    changedFields: ["description"],
  });
  const result = await compareToolDefaultChanges(soft, notice, before, after);
  assert.equal(result.status, "fallback");
  assert.match(result.reason, /not reported as changed/);
});

test("refuses non-soft-warning comparisons and mismatched snapshots", async () => {
  const before = {
    name: "lookup",
    inputSchema: { type: "object", properties: { x: { default: 1 } } },
  };
  const after = {
    name: "lookup",
    inputSchema: { type: "object", properties: { x: { default: 2 } } },
  };
  const { notice } = await fixture(before, after);
  assert.equal(
    await compareToolDefaultChanges(denied, notice, before, after),
    null,
  );
  const result = await compareToolDefaultChanges(soft, notice, after, before);
  assert.equal(result.status, "fallback");
  assert.match(result.reason, /does not match/);
});

test("rendered section and announcement retain server identity, versions, and existing destination", async () => {
  const alphaBefore = {
    name: "lookup",
    inputSchema: { type: "object", properties: { x: { default: 1 } } },
  };
  const alphaAfter = {
    name: "lookup",
    inputSchema: { type: "object", properties: { x: { default: 2 } } },
  };
  const betaBefore = {
    name: "lookup",
    inputSchema: { type: "object", properties: { y: { default: 1 } } },
  };
  const betaAfter = {
    name: "lookup",
    inputSchema: { type: "object", properties: { y: { default: 2 } } },
  };
  const alpha = await fixture(alphaBefore, alphaAfter, { server: "alpha" });
  const beta = await fixture(betaBefore, betaAfter, { server: "beta" });
  const alphaSection = await toolDefaultChangesSection(
    soft,
    alpha.notice,
    alpha.before,
    alpha.after,
  );
  const betaSection = await toolDefaultChangesSection(
    soft,
    beta.notice,
    beta.before,
    beta.after,
  );
  const alphaResult = await compareToolDefaultChanges(
    soft,
    alpha.notice,
    alpha.before,
    alpha.after,
  );
  const betaResult = await compareToolDefaultChanges(
    soft,
    beta.notice,
    beta.before,
    beta.after,
  );
  assert.match(text(alphaSection), /lookup on server alpha/);
  assert.match(renderNodes([alphaSection]), /https:\/\/example\.test\/compare/);
  assert.match(text(betaSection), /lookup on server beta/);
  assert.match(alphaResult.announcement, /lookup on server alpha/);
  assert.match(betaResult.announcement, /lookup on server beta/);
  assert.ok(text(alphaSection).includes(alpha.notice.previousVersion));
  assert.ok(text(alphaSection).includes(alpha.notice.currentVersion));
  const html = renderNodes([alphaSection]);
  assert.match(html, /Input default changes/);
  assert.match(html, /Default replaced/);
  assert.doesNotMatch(html, /<button|<form/);
});
