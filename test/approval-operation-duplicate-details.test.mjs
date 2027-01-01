import test from "node:test";
import assert from "node:assert/strict";
import {
  compareApprovalReviewByOperation as compact,
  compareApprovalReviewByOperationDetailed as detailed,
} from "../packages/core/src/approval-review-by-operation.ts";

const repo = "github.com/example/skills";
const original = `sha256:${"a".repeat(64)}`;
const changed = `sha256:${"b".repeat(64)}`;
const allowed = {
  outcome: "allowed",
  reason: "The approved version matches.",
  requiresHumanApproval: false,
};

function tool(server) {
  return {
    kind: "tool",
    itemId: `${server}/read`,
    name: "read",
    version: original,
    repo: null,
    path: null,
    server,
    ...allowed,
  };
}

function skill(path) {
  return {
    kind: "skill",
    itemId: `${repo}/${path}`,
    name: "read",
    version: "c".repeat(40),
    repo,
    path,
    server: null,
    ...allowed,
  };
}

test("a failed scan stays visible between repeated downloads opposite one load", () => {
  const first = tool("alpha");
  const paused = {
    ...first,
    version: changed,
    outcome: "paused",
    reason: "The security scan failed.",
    requiresHumanApproval: true,
  };
  const load = {
    ...first,
    version: changed,
    outcome: "approval-required",
    reason: "The new fingerprint needs approval.",
    requiresHumanApproval: true,
  };
  const downloads = [first, tool("beta"), paused, first];
  const loads = [tool("beta"), load];
  const [entry] = detailed(downloads, loads).entries;
  assert.deepEqual(entry.download, {
    status: "ambiguous",
    records: [
      { position: 0, decision: first },
      { position: 2, decision: paused },
      { position: 3, decision: first },
    ],
  });
  assert.deepEqual(entry.load, {
    status: "unique",
    records: [{ position: 1, decision: load }],
  });
  assert.equal(entry.versionMismatch, null);
  assert.equal(entry.downloadQuestion, null);
  assert.equal(entry.loadQuestion, true);

  assert.deepEqual(compact(downloads, loads).entries[0], {
    kind: "tool",
    key: "tool\0alpha\0read",
    itemId: "alpha/read",
    repo: null,
    path: null,
    server: "alpha",
    name: "read",
    download: null,
    load,
    downloadQuestion: null,
    loadQuestion: true,
    questionAtBoth: false,
    questionOnlyAtDownload: false,
    questionOnlyAtLoad: false,
    versionMismatch: false,
    missingDownload: true,
    missingLoad: false,
  });
});

test("identical repeats on both sides never establish a pair", () => {
  const member = skill("skills/one");
  const repeats = [member, { ...member }];
  const [entry] = detailed(repeats, repeats).entries;
  for (const side of [entry.download, entry.load]) {
    assert.deepEqual(side, {
      status: "ambiguous",
      records: [
        { position: 0, decision: member },
        { position: 1, decision: member },
      ],
    });
  }
  assert.equal(entry.downloadQuestion, null);
  assert.equal(entry.loadQuestion, null);
  assert.equal(entry.versionMismatch, null);
});

test("absent and ambiguous sides remain distinct even with no unique decision", () => {
  const a = skill("skills/one");
  const b = skill("skills/two");
  const renamed = { ...b, name: "renamed", version: "d".repeat(40) };
  const downloads = [a, a];
  const loads = [b, { ...b, path: "" }, renamed];
  const [one, two] = detailed(downloads, loads).entries;
  assert.equal(one.download.status, "ambiguous");
  assert.deepEqual(one.load, { status: "absent", records: [] });
  assert.deepEqual(two.download, { status: "absent", records: [] });
  assert.deepEqual(two.load, {
    status: "ambiguous",
    records: [
      { position: 0, decision: b },
      { position: 2, decision: renamed },
    ],
  });
  for (const entry of compact(downloads, loads).entries) {
    assert.equal(entry.missingDownload, true);
    assert.equal(entry.missingLoad, true);
  }
});

test("equal names stay separate by folder and server in stable member order", () => {
  const a = skill("skills/a");
  const b = skill("skills/b");
  const x = tool("x");
  const y = tool("y");
  const updated = {
    ...x,
    version: changed,
    outcome: "soft-warning",
    reason: "The fingerprint changed.",
  };
  const downloads = [y, b, x, a, y];
  const loads = [updated, b, a, a];
  for (const [left, right] of [
    [downloads, loads],
    [downloads.toReversed(), loads.toReversed()],
  ]) {
    const { entries } = detailed(left, right);
    assert.deepEqual(
      entries.map(({ itemId, download, load, versionMismatch }) => [
        itemId,
        download.status,
        load.status,
        versionMismatch,
      ]),
      [
        [a.itemId, "unique", "ambiguous", null],
        [b.itemId, "unique", "unique", false],
        [x.itemId, "unique", "unique", true],
        [y.itemId, "ambiguous", "absent", null],
      ],
    );
    assert.deepEqual(
      entries.map((e) => e.key),
      compact(left, right).entries.map((e) => e.key),
    );
    assert.equal(entries[2].download.records[0].decision.version, original);
    assert.deepEqual(entries[2].load.records[0].decision, updated);
  }
});

test("the review is a frozen snapshot independent of later edits on either side", () => {
  const downloads = [tool("alpha"), tool("alpha")];
  const loads = [tool("alpha")];
  const before = structuredClone({ downloads, loads });
  const review = detailed(downloads, loads);
  assert.deepEqual({ downloads, loads }, before);
  const saved = structuredClone(review);
  downloads[0].version = changed;
  downloads[1].reason = "Edited";
  loads[0].requiresHumanApproval = true;
  downloads.length = 0;
  loads.push(tool("beta"));
  assert.deepEqual(review, saved);

  function checkFrozen(value) {
    if (value === null || typeof value !== "object") return;
    assert.ok(Object.isFrozen(value));
    for (const child of Object.values(value)) checkFrozen(child);
  }
  checkFrozen(review);
});

test("the detailed comparison shares the compact input checks", () => {
  assert.throws(() => detailed(null, []), TypeError);
  assert.throws(() => detailed([], {}), TypeError);
  assert.deepEqual(detailed([], []), { entries: [] });
});
