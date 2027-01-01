import test from "node:test";
import assert from "node:assert/strict";
import { decideMixedBelt } from "../packages/core/src/mixed-belt-decisions.ts";
import { compareApprovalReviewByOperation } from "../packages/core/src/approval-review-by-operation.ts";

const REPO = "github.com/acme/skills";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const FP_A = `sha256:${"a".repeat(64)}`;
const FP_B = `sha256:${"b".repeat(64)}`;

function evidence({ setting, operation, itemId, version }) {
  return {
    valid: true,
    scope: "belt",
    scopeId: "belt:demo",
    setting,
    operations: [operation],
    itemId,
    approvedVersion: version,
  };
}

function decide(operation, setting, items, overrides = {}) {
  const skillFacts = items
    .filter((item) => item.kind === "skill")
    .map((item) => ({
      repo: item.repo,
      path: item.path,
      commit: item.commit,
      isNewItem: item.isNewItem ?? false,
      scan: item.scan ?? "passed",
      evidence: item.evidence,
    }));
  const toolFacts = items
    .filter((item) => item.kind === "tool")
    .map((item) => ({
      server: item.server,
      name: item.name,
      fingerprint: item.fingerprint,
      isNewItem: item.isNewItem ?? false,
      scan: item.scan ?? "passed",
      evidence: item.evidence,
    }));
  const beltItems = [
    ...items.filter((item) => item.kind === "skill"),
    ...new Map(
      items
        .filter((item) => item.kind === "tool")
        .map((item) => [item.server, item]),
    ).values(),
  ].map((item) =>
    item.kind === "skill"
      ? {
          kind: "skill",
          name: item.name,
          repo: item.repo,
          path: item.path,
          commit: item.commit,
        }
      : {
          kind: "tool",
          server: item.server,
          tools: items
            .filter(
              (tool) => tool.kind === "tool" && tool.server === item.server,
            )
            .map((tool) => ({
              name: tool.name,
              fingerprint: tool.fingerprint,
            })),
        },
  );
  return decideMixedBelt({
    belt: { items: beltItems },
    operation,
    scope: "belt",
    scopeId: "belt:demo",
    setting,
    skillFacts,
    toolFacts,
    ...overrides,
  });
}

function skill(path, setting, operation, version = COMMIT) {
  const itemId = `${REPO}/${path}`;
  return {
    kind: "skill",
    name: "same-name",
    repo: REPO,
    path,
    commit: version,
    evidence: evidence({ setting, operation, itemId, version }),
  };
}

function tool(name, setting, operation, fingerprint = FP_A, overrides = {}) {
  const itemId = `server/${name}`;
  return {
    kind: "tool",
    server: "server",
    name,
    fingerprint,
    evidence: evidence({
      setting,
      operation: overrides.evidenceOperation ?? operation,
      itemId,
      version: overrides.approvedVersion ?? fingerprint,
    }),
    ...overrides,
  };
}

test("pairs by repository folder and server tool, not display name, with shuffled rows", () => {
  const downloadItems = [
    skill("skills/one", "one-time", "download"),
    skill("skills/two", "one-time", "download"),
    tool("read", "one-time", "download"),
  ];
  const loadItems = [
    skill("skills/two", "one-time", "load"),
    tool("read", "one-time", "load"),
    skill("skills/one", "one-time", "load"),
  ];
  const download = decide("download", "one-time", downloadItems);
  const load = decide("load", "one-time", loadItems);
  const result = compareApprovalReviewByOperation(
    [...download].reverse(),
    [...load].reverse(),
  );

  assert.equal(result.entries.length, 3);
  for (const entry of result.entries) {
    assert.equal(
      entry.download.outcome,
      download.find((row) => row.itemId === entry.itemId).outcome,
    );
    assert.equal(
      entry.load.reason,
      load.find((row) => row.itemId === entry.itemId).reason,
    );
    assert.equal(
      entry.questionAtBoth,
      entry.download.requiresHumanApproval && entry.load.requiresHumanApproval,
    );
    assert.equal(entry.versionMismatch, false);
  }
  assert.deepEqual(
    result.entries
      .filter((entry) => entry.kind === "skill")
      .map((entry) => entry.path),
    ["skills/one", "skills/two"],
  );
});

test("keeps one-time and update decisions separate and flags a changed fingerprint", () => {
  const item = tool("read", "one-time", "download", FP_B, {
    approvedVersion: FP_A,
  });
  const download = decide("download", "one-time", [item]);
  const updateItem = tool("read", "one-time-plus-updates", "load", FP_B, {
    approvedVersion: FP_A,
  });
  const load = decide("load", "one-time-plus-updates", [updateItem]);
  const entry = compareApprovalReviewByOperation(download, load).entries[0];
  assert.equal(entry.download.outcome, "approval-required");
  assert.equal(entry.load.outcome, "soft-warning");
  assert.equal(entry.questionOnlyAtDownload, true);
  assert.equal(entry.versionMismatch, false);

  const oldFingerprint = decide("download", "one-time", [
    tool("read", "one-time", "download", FP_A),
  ]);
  const changedFingerprint = decide("load", "one-time-plus-updates", [
    tool("read", "one-time-plus-updates", "load", FP_B),
  ]);
  const changed = compareApprovalReviewByOperation(
    oldFingerprint,
    changedFingerprint,
  ).entries[0];
  assert.equal(changed.versionMismatch, true);
  assert.equal(changed.download.version, FP_A);
  assert.equal(changed.load.version, FP_B);
});

test("separates questions unique to a step and flags a missing counterpart", () => {
  const item = {
    ...skill("skills/one", "one-time", "download"),
    evidence: evidence({
      setting: "one-time",
      operation: "load",
      itemId: `${REPO}/skills/one`,
      version: COMMIT,
    }),
  };
  const download = decide("download", "one-time", [item]);
  const load = decide("load", "one-time-plus-updates", [
    skill("skills/one", "one-time-plus-updates", "load"),
  ]);
  const entry = compareApprovalReviewByOperation(download, load).entries[0];
  assert.equal(entry.questionOnlyAtDownload, true);
  assert.equal(entry.questionOnlyAtLoad, false);
  assert.equal(entry.questionAtBoth, false);

  const downloadAllowed = decide("download", "one-time", [
    skill("skills/one", "one-time", "download"),
  ]);
  const loadNeedsApproval = decide("load", "one-time", [
    {
      ...skill("skills/one", "one-time", "load"),
      evidence: evidence({
        setting: "one-time",
        operation: "download",
        itemId: `${REPO}/skills/one`,
        version: COMMIT,
      }),
    },
  ]);
  const loadOnly = compareApprovalReviewByOperation(
    downloadAllowed,
    loadNeedsApproval,
  ).entries[0];
  assert.equal(loadOnly.questionOnlyAtDownload, false);
  assert.equal(loadOnly.questionOnlyAtLoad, true);

  const missing = compareApprovalReviewByOperation(download, []).entries[0];
  assert.equal(missing.missingLoad, true);
  assert.equal(missing.load, null);
  assert.equal(missing.loadQuestion, null);
  assert.equal(missing.questionOnlyAtDownload, false);
});

test("keeps ambiguous identities when the other operation has no decision", () => {
  const downloadDuplicates = decide("download", "one-time", [
    skill("skills/one", "one-time", "download"),
    {
      ...skill("skills/one", "one-time", "download"),
      commit: "fedcba9876543210fedcba9876543210fedcba98",
    },
  ]);
  const missingLoad = compareApprovalReviewByOperation(
    downloadDuplicates,
    [],
  ).entries;

  assert.equal(missingLoad.length, 1);
  assert.equal(missingLoad[0].itemId, `${REPO}/skills/one`);
  assert.equal(missingLoad[0].download, null);
  assert.equal(missingLoad[0].load, null);
  assert.equal(missingLoad[0].missingDownload, true);
  assert.equal(missingLoad[0].missingLoad, true);

  const loadDuplicates = decide("load", "one-time", [
    skill("skills/one", "one-time", "load"),
    {
      ...skill("skills/one", "one-time", "load"),
      commit: "fedcba9876543210fedcba9876543210fedcba98",
    },
  ]);
  const missingDownload = compareApprovalReviewByOperation(
    [],
    loadDuplicates,
  ).entries;

  assert.equal(missingDownload.length, 1);
  assert.equal(missingDownload[0].itemId, `${REPO}/skills/one`);
  assert.equal(missingDownload[0].download, null);
  assert.equal(missingDownload[0].load, null);
  assert.equal(missingDownload[0].missingDownload, true);
  assert.equal(missingDownload[0].missingLoad, true);
});

test("preserves paused and unverified outcomes and their original reasons", () => {
  const failed = decide("download", "never-ask", [
    { ...tool("read", "never-ask", "download"), scan: "failed" },
  ]);
  const absent = decide(
    "load",
    "never-ask",
    [tool("read", "never-ask", "load")],
    { toolFacts: [] },
  );
  const entry = compareApprovalReviewByOperation(failed, absent).entries[0];
  assert.equal(entry.download.outcome, "paused");
  assert.match(entry.download.reason, /scan failed/i);
  assert.equal(entry.load.outcome, "unverified");
  assert.match(entry.load.reason, /missing/i);
  assert.equal(entry.questionAtBoth, true);
});

test("rejects non-array inputs", () => {
  assert.throws(() => compareApprovalReviewByOperation(null, []), TypeError);
  assert.throws(
    () => compareApprovalReviewByOperation([], undefined),
    TypeError,
  );
});
