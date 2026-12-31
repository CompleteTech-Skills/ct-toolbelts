import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { compareApprovalDownloadLoadStages } from "../packages/core/src/approval-download-load-stages.ts";

const version = `sha256:${"a".repeat(64)}`;

function item(kind, itemId, operation, overrides = {}) {
  const facts = {
    operation,
    scope: "belt",
    scopeId: "belt:writing",
    setting: "never-ask",
    itemId,
    currentVersion: version,
    isNewItem: false,
    scan: "passed",
    evidence: {
      valid: true,
      scope: "belt",
      scopeId: "belt:writing",
      setting: "never-ask",
      operations: ["load"],
    },
    ...overrides,
  };
  return {
    kind,
    itemId,
    version,
    facts,
    decision: decideApproval(facts),
  };
}

function compare(download, load) {
  return compareApprovalDownloadLoadStages({ download, load });
}

test("rejects facts from the other stage", () => {
  assert.throws(
    () => compare([item("skill", "skill:writer", "load")], []),
    /download stage facts must use the download operation/,
  );
  assert.throws(
    () => compare([], [item("skill", "skill:writer", "download")]),
    /load stage facts must use the load operation/,
  );
});

test("rejects facts whose item ID differs from the containing row", () => {
  assert.throws(
    () =>
      compare(
        [item("skill", "skill:writer", "download", { itemId: "skill:other" })],
        [],
      ),
    /facts item ID must match the stage item ID/,
  );
});

test("rejects facts for a stale or different current version", () => {
  assert.throws(
    () =>
      compare(
        [
          item("skill", "skill:writer", "download", {
            currentVersion: `sha256:${"b".repeat(64)}`,
          }),
        ],
        [],
      ),
    /facts current version must match the stage version/,
  );
});

test("same tool names on different servers remain separate rows", () => {
  const rows = compare(
    [item("tool", "server-one/search", "download")],
    [item("tool", "server-two/search", "load")],
  );
  assert.deepEqual(
    rows.map(({ itemId, match }) => [itemId, match]),
    [
      ["server-one/search", "download-only"],
      ["server-two/search", "load-only"],
    ],
  );
});

test("pairs consistent facts while keeping each stage's evidence independent", () => {
  const download = item("tool", "server/search", "download", {
    setting: "one-time",
    evidence: {
      valid: true,
      scope: "belt",
      scopeId: "belt:writing",
      setting: "one-time",
      operations: ["download"],
      itemId: "server/search",
      approvedVersion: version,
    },
  });
  const load = item("tool", "server/search", "load", {
    setting: "one-time",
    evidence: undefined,
  });
  const [row] = compare([download], [load]);
  assert.equal(row.match, "paired");
  assert.equal(row.download.outcome, "allowed");
  assert.equal(row.load.outcome, "approval-required");
  assert.equal(row.downloadDecisionMatchesRule, true);
  assert.equal(row.loadDecisionMatchesRule, true);
});

test("missing counterparts remain valid", () => {
  const rows = compare(
    [item("skill", "skill:download-only", "download")],
    [item("skill", "skill:load-only", "load")],
  );
  assert.deepEqual(
    rows.map(({ match }) => match),
    ["download-only", "load-only"],
  );
});
