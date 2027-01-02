import test from "node:test";
import assert from "node:assert/strict";
import { reviewRecipientRemainderProvenance } from "../packages/core/src/recipient-remainder-provenance.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  RECIPIENT_CHOICE_ACTION,
  reviewRecipientAvailability,
} from "../packages/picker/src/recipient-choice-screen.ts";
import {
  createRecipientRecheckHistory,
  recordRecipientRecheck,
  recipientRecheckHistoryView,
  submitRecipientRecheckHistoryChoice,
} from "../packages/picker/src/recipient-recheck-history.ts";
import { recipientRemainderPositionMap } from "../packages/picker/src/recipient-remainder-position-map.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const fp = (digit) => `sha256:${digit.repeat(64)}`;

function freezeValue(value) {
  if (value === null || typeof value !== "object") return value;
  for (const key of Object.keys(value)) {
    freezeValue(value[key]);
  }
  return Object.freeze(value);
}

function fixedBelt() {
  return freezeValue({
    name: "recovery-position-belt",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "restored-skill",
        repo: "github.com/example-org/restored-skills",
        path: "skills/restored",
        commit: COMMIT_A,
      },
      {
        kind: "tool",
        server: "primary-local",
        tools: [
          { name: "first", fingerprint: fp("1") },
          { name: "middle", fingerprint: fp("2") },
          { name: "last", fingerprint: fp("3") },
        ],
      },
      {
        kind: "tool",
        server: "backup-local",
        tools: [
          { name: "sync_index", fingerprint: fp("4") },
          { name: "export_notes", fingerprint: fp("5") },
        ],
      },
    ],
  });
}

function buildPreviewRows(items) {
  return freezeValue(
    items.flatMap((item) =>
      item.kind === "skill"
        ? [
            {
              kind: "skill",
              name: item.name,
              provider: item.repo.split("/")[1],
              repo: item.repo,
              path: item.path,
              commit: item.commit,
            },
          ]
        : item.tools.map((tool) => ({
            kind: "tool",
            server: item.server,
            tool: tool.name,
            fingerprint: tool.fingerprint,
            address: item.package ?? item.url ?? null,
          })),
    ),
  );
}

function rowId(row) {
  return row.kind === "skill"
    ? `skill:${row.repo}:${row.path}:${row.commit}`
    : `tool:${row.server}:${row.tool}`;
}

function compactRows(map) {
  return map.rows.map((row) => ({
    id: rowId(row),
    originalPosition: row.originalPosition,
    remainingPosition: row.remainingPosition,
    itemPosition: row.itemPosition,
    omissionReason: row.omissionReason,
  }));
}

function survivorIds(map) {
  return map.rows
    .filter((row) => row.remainingPosition !== null)
    .sort((left, right) => left.remainingPosition - right.remainingPosition)
    .map((row) => rowId(row));
}

function offeredChoices(html) {
  return [...html.matchAll(/name="choice" value="([^"]+)"/g)].map(
    (match) => match[1],
  );
}

function formValues(reviewId, choice) {
  return {
    action: [RECIPIENT_CHOICE_ACTION],
    reviewId: [reviewId],
    choice: [choice],
  };
}

function runSequence() {
  const belt = fixedBelt();
  const originalRows = buildPreviewRows(belt.items);

  // Check 1 (initial): restored-skill missing, primary-local present (3 rows), backup-local absent.
  const facts1 = {
    repoAccess: () => "no-access",
    serverPresent: (server) => server === "primary-local",
  };
  // Check 2: missing skill restored, middle tool omitted from proposal, backup-local still absent.
  const facts2 = {
    repoAccess: () => "readable",
    serverPresent: (server) => server === "primary-local",
  };
  // Check 3: whole primary-local server unavailable alongside backup-local; only skill survives.
  const facts3 = {
    repoAccess: () => "readable",
    serverPresent: () => false,
  };
  // Check 4 (partial recovery): backup-local recovers while primary-local lookup fails (not checked).
  // Surviving row count returns to 3 (skill + 2 backup-local tools) with completely different identities.
  const facts4 = {
    repoAccess: () => "readable",
    serverPresent: (server) => {
      if (server === "backup-local") return true;
      throw new Error("synthetic local server lookup failure");
    },
  };

  const r1 = reviewRecipientAvailability(belt, facts1);
  const r2 = reviewRecipientAvailability(belt, facts2);
  const r3 = reviewRecipientAvailability(belt, facts3);
  const r4 = reviewRecipientAvailability(belt, facts4);

  const h1 = createRecipientRecheckHistory(r1);
  const h2 = recordRecipientRecheck(h1, r2);
  const h3 = recordRecipientRecheck(h2.history, r3);
  const h4 = recordRecipientRecheck(h3.history, r4);

  const p1 = reviewRecipientRemainderProvenance({
    items: belt.items,
    facts: facts1,
    choice: "load-rest",
  });
  const p2 = reviewRecipientRemainderProvenance({
    items: belt.items,
    facts: facts2,
    choice: "load-rest",
  });
  const p3 = reviewRecipientRemainderProvenance({
    items: belt.items,
    facts: facts3,
    choice: "load-rest",
  });
  const p4 = reviewRecipientRemainderProvenance({
    items: belt.items,
    facts: facts4,
    choice: "load-rest",
  });

  const m1 = recipientRemainderPositionMap(originalRows, belt.items, p1);
  const m2 = recipientRemainderPositionMap(originalRows, belt.items, p2, [
    belt.items[0],
    {
      ...belt.items[1],
      tools: [belt.items[1].tools[0], belt.items[1].tools[2]],
    },
  ]);
  const m3 = recipientRemainderPositionMap(originalRows, belt.items, p3);
  const m4 = recipientRemainderPositionMap(originalRows, belt.items, p4);

  return {
    belt,
    originalRows,
    reviews: { r1, r2, r3, r4 },
    histories: { h1, h2, h3, h4 },
    provenance: { p1, p2, p3, p4 },
    maps: { m1, m2, m3, m4 },
  };
}

test("tracks exact remainder positions, compacted offsets, reasons and unchanged snapshots across reversals", () => {
  const { belt, originalRows, reviews, histories, provenance, maps } =
    runSequence();

  const beltSnapshot = JSON.stringify(belt);
  const rowsSnapshot = JSON.stringify(originalRows);
  const h1Snapshot = JSON.stringify(histories.h1);
  const h2Snapshot = JSON.stringify(histories.h2.history);
  const h3Snapshot = JSON.stringify(histories.h3.history);
  const m1Snapshot = JSON.stringify(maps.m1);
  const m2Snapshot = JSON.stringify(maps.m2);
  const m3Snapshot = JSON.stringify(maps.m3);

  const skillId = `skill:${belt.items[0].repo}:${belt.items[0].path}:${COMMIT_A}`;

  // Step 1: initial remainder has 3 rows from primary-local (positions 2..4 -> 1..3).
  assert.equal(maps.m1.canLoad, true);
  assert.deepEqual(compactRows(maps.m1), [
    {
      id: skillId,
      originalPosition: 1,
      remainingPosition: null,
      itemPosition: 1,
      omissionReason: "repo-no-access",
    },
    {
      id: "tool:primary-local:first",
      originalPosition: 2,
      remainingPosition: 1,
      itemPosition: 2,
      omissionReason: null,
    },
    {
      id: "tool:primary-local:middle",
      originalPosition: 3,
      remainingPosition: 2,
      itemPosition: 2,
      omissionReason: null,
    },
    {
      id: "tool:primary-local:last",
      originalPosition: 4,
      remainingPosition: 3,
      itemPosition: 2,
      omissionReason: null,
    },
    {
      id: "tool:backup-local:sync_index",
      originalPosition: 5,
      remainingPosition: null,
      itemPosition: 3,
      omissionReason: "server-without-address",
    },
    {
      id: "tool:backup-local:export_notes",
      originalPosition: 6,
      remainingPosition: null,
      itemPosition: 3,
      omissionReason: "server-without-address",
    },
  ]);

  // Step 2: skill restored, middle tool omitted -> primary-local:last compacts from 4 to 3.
  assert.equal(maps.m2.canLoad, true);
  assert.deepEqual(compactRows(maps.m2), [
    {
      id: skillId,
      originalPosition: 1,
      remainingPosition: 1,
      itemPosition: 1,
      omissionReason: null,
    },
    {
      id: "tool:primary-local:first",
      originalPosition: 2,
      remainingPosition: 2,
      itemPosition: 2,
      omissionReason: null,
    },
    {
      id: "tool:primary-local:middle",
      originalPosition: 3,
      remainingPosition: null,
      itemPosition: 2,
      omissionReason: null,
    },
    {
      id: "tool:primary-local:last",
      originalPosition: 4,
      remainingPosition: 3,
      itemPosition: 2,
      omissionReason: null,
    },
    {
      id: "tool:backup-local:sync_index",
      originalPosition: 5,
      remainingPosition: null,
      itemPosition: 3,
      omissionReason: "server-without-address",
    },
    {
      id: "tool:backup-local:export_notes",
      originalPosition: 6,
      remainingPosition: null,
      itemPosition: 3,
      omissionReason: "server-without-address",
    },
  ]);

  // Step 3: whole primary-local server unavailable; only restored-skill survives.
  assert.equal(maps.m3.canLoad, true);
  assert.deepEqual(compactRows(maps.m3), [
    {
      id: skillId,
      originalPosition: 1,
      remainingPosition: 1,
      itemPosition: 1,
      omissionReason: null,
    },
    {
      id: "tool:primary-local:first",
      originalPosition: 2,
      remainingPosition: null,
      itemPosition: 2,
      omissionReason: "server-without-address",
    },
    {
      id: "tool:primary-local:middle",
      originalPosition: 3,
      remainingPosition: null,
      itemPosition: 2,
      omissionReason: "server-without-address",
    },
    {
      id: "tool:primary-local:last",
      originalPosition: 4,
      remainingPosition: null,
      itemPosition: 2,
      omissionReason: "server-without-address",
    },
    {
      id: "tool:backup-local:sync_index",
      originalPosition: 5,
      remainingPosition: null,
      itemPosition: 3,
      omissionReason: "server-without-address",
    },
    {
      id: "tool:backup-local:export_notes",
      originalPosition: 6,
      remainingPosition: null,
      itemPosition: 3,
      omissionReason: "server-without-address",
    },
  ]);

  // Step 4: partial recovery returns to the initial count (3) with completely different identities.
  assert.equal(maps.m4.canLoad, true);
  assert.deepEqual(compactRows(maps.m4), [
    {
      id: skillId,
      originalPosition: 1,
      remainingPosition: 1,
      itemPosition: 1,
      omissionReason: null,
    },
    {
      id: "tool:primary-local:first",
      originalPosition: 2,
      remainingPosition: null,
      itemPosition: 2,
      omissionReason: "server-presence-not-checked",
    },
    {
      id: "tool:primary-local:middle",
      originalPosition: 3,
      remainingPosition: null,
      itemPosition: 2,
      omissionReason: "server-presence-not-checked",
    },
    {
      id: "tool:primary-local:last",
      originalPosition: 4,
      remainingPosition: null,
      itemPosition: 2,
      omissionReason: "server-presence-not-checked",
    },
    {
      id: "tool:backup-local:sync_index",
      originalPosition: 5,
      remainingPosition: 2,
      itemPosition: 3,
      omissionReason: null,
    },
    {
      id: "tool:backup-local:export_notes",
      originalPosition: 6,
      remainingPosition: 3,
      itemPosition: 3,
      omissionReason: null,
    },
  ]);

  assert.equal(survivorIds(maps.m1).length, survivorIds(maps.m4).length);
  assert.deepEqual(survivorIds(maps.m1), [
    "tool:primary-local:first",
    "tool:primary-local:middle",
    "tool:primary-local:last",
  ]);
  assert.deepEqual(survivorIds(maps.m4), [
    skillId,
    "tool:backup-local:sync_index",
    "tool:backup-local:export_notes",
  ]);
  assert.deepEqual(
    survivorIds(maps.m4).filter((id) => survivorIds(maps.m1).includes(id)),
    [],
  );

  // Every omission in the final map carries the exact message from the provenance review.
  const primaryExcluded = provenance.p4.excluded.find(
    (entry) => entry.server === "primary-local",
  );
  assert.ok(primaryExcluded !== undefined);
  for (const row of maps.m4.rows.filter((r) => r.server === "primary-local")) {
    assert.equal(row.omissionReason, "server-presence-not-checked");
    assert.equal(row.omissionMessage, primaryExcluded.message);
  }

  // History records the full sequence of reversals for the same belt revision.
  const { h4 } = histories;
  assert.equal(h4.reset, false);
  assert.equal(h4.summary.reviewCount, 4);
  assert.equal(h4.summary.stepDiffs.length, 3);
  assert.equal(h4.summary.initialReviewId, reviews.r1.reviewId);
  assert.equal(h4.summary.latestReviewId, reviews.r4.reviewId);
  assert.equal(h4.summary.hasChanges, true);
  assert.deepEqual(
    h4.summary.recovered.map((item) => item.label),
    ["restored-skill", "backup-local"],
  );
  assert.deepEqual(
    h4.summary.newlyUnavailable.map((item) => item.label),
    ["primary-local"],
  );
  assert.equal(
    h4.summary.newlyUnavailable[0].currentReason,
    "server-presence-not-checked",
  );
  assert.deepEqual(h4.summary.stayedUnavailable, []);
  assert.deepEqual(h4.summary.recoveredAndFailedAgain, []);

  // Rendered view displays the omission reason and offers only load-rest and cancel for r4.
  const html = renderPage(recipientRecheckHistoryView(h4.history));
  assert.ok(html.includes("Recovered since initial review (2)"));
  assert.ok(html.includes("Newly unavailable since initial review (1)"));
  assert.ok(html.includes("restored-skill"));
  assert.ok(html.includes("backup-local"));
  assert.ok(html.includes("primary-local"));
  assert.ok(html.includes("Local server presence could not be checked"));
  assert.ok(html.includes("Repository not accessible"));
  assert.ok(html.includes("Local server not present and has no address"));
  assert.deepEqual(offeredChoices(html), ["load-rest", "cancel"]);
  assert.ok(html.includes(`value="${reviews.r4.reviewId}"`));

  // Stale review IDs from earlier checks are refused with no items.
  for (const staleReview of [reviews.r1, reviews.r2, reviews.r3]) {
    const stale = submitRecipientRecheckHistoryChoice(
      formValues(staleReview.reviewId, "load-rest"),
      h4.history,
    );
    assert.equal(stale.status, "refreshed");
    assert.equal(stale.reason, "stale-review");
    assert.deepEqual(stale.items, []);
  }

  // Fresh choice stops at the recipient decision with only the surviving items.
  const accepted = submitRecipientRecheckHistoryChoice(
    formValues(reviews.r4.reviewId, "load-rest"),
    h4.history,
  );
  assert.equal(accepted.status, "continue");
  assert.equal(accepted.reviewId, reviews.r4.reviewId);
  assert.equal(accepted.choice, "load-rest");
  assert.deepEqual(
    accepted.items.map((item) =>
      item.kind === "skill" ? item.name : item.server,
    ),
    ["restored-skill", "backup-local"],
  );
  assert.equal(provenance.p4.proposedOnly, true);
  assert.equal(provenance.p4.setupPerformed, false);
  assert.equal(provenance.p4.downloadPerformed, false);

  // Earlier snapshots and inputs remain unchanged.
  assert.equal(JSON.stringify(belt), beltSnapshot);
  assert.equal(JSON.stringify(originalRows), rowsSnapshot);
  assert.equal(JSON.stringify(histories.h1), h1Snapshot);
  assert.equal(JSON.stringify(histories.h2.history), h2Snapshot);
  assert.equal(JSON.stringify(histories.h3.history), h3Snapshot);
  assert.equal(JSON.stringify(maps.m1), m1Snapshot);
  assert.equal(JSON.stringify(maps.m2), m2Snapshot);
  assert.equal(JSON.stringify(maps.m3), m3Snapshot);
});

test("cancel path rejects stale reviewId, loads nothing and leaves earlier snapshots unchanged", () => {
  const { belt, originalRows, reviews, histories, maps } = runSequence();
  const h1Snapshot = JSON.stringify(histories.h1);
  const m1Snapshot = JSON.stringify(maps.m1);
  const m2Snapshot = JSON.stringify(maps.m2);
  const m3Snapshot = JSON.stringify(maps.m3);

  const staleCancel = submitRecipientRecheckHistoryChoice(
    formValues(reviews.r1.reviewId, "cancel"),
    histories.h4.history,
  );
  assert.equal(staleCancel.status, "refreshed");
  assert.equal(staleCancel.reason, "stale-review");
  assert.deepEqual(staleCancel.items, []);

  const cancelled = submitRecipientRecheckHistoryChoice(
    formValues(reviews.r4.reviewId, "cancel"),
    histories.h4.history,
  );
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(cancelled.items, []);
  const html = renderPage(cancelled.view);
  assert.ok(html.includes("Import cancelled. No items were loaded."));
  assert.ok(html.includes("Local server presence could not be checked"));

  const cancelledReview = reviewRecipientRemainderProvenance({
    items: belt.items,
    facts: {
      repoAccess: () => "readable",
      serverPresent: (server) => {
        if (server === "backup-local") return true;
        throw new Error("synthetic local server lookup failure");
      },
    },
    choice: "cancel",
  });
  const cancelledMap = recipientRemainderPositionMap(
    originalRows,
    belt.items,
    cancelledReview,
  );
  assert.equal(cancelledMap.canLoad, false);
  assert.ok(cancelledMap.rows.every((row) => row.remainingPosition === null));
  assert.deepEqual(
    cancelledMap.rows.map((row) => row.omissionReason),
    [
      null,
      "server-presence-not-checked",
      "server-presence-not-checked",
      "server-presence-not-checked",
      null,
      null,
    ],
  );

  assert.equal(JSON.stringify(histories.h1), h1Snapshot);
  assert.equal(JSON.stringify(maps.m1), m1Snapshot);
  assert.equal(JSON.stringify(maps.m2), m2Snapshot);
  assert.equal(JSON.stringify(maps.m3), m3Snapshot);
});

test("rejects an earlier proposal containing rows excluded by the current check", () => {
  const { belt, originalRows, provenance } = runSequence();

  // p1 proposed primary-local, which is excluded in p4.
  assert.throws(
    () =>
      recipientRemainderPositionMap(
        originalRows,
        belt.items,
        provenance.p4,
        provenance.p1.proposedItems,
      ),
    /Remainder row/,
  );

  // p2's filtered proposal (restored-skill + primary-local first/last) is also rejected in p4.
  assert.throws(
    () =>
      recipientRemainderPositionMap(originalRows, belt.items, provenance.p4, [
        belt.items[0],
        {
          ...belt.items[1],
          tools: [belt.items[1].tools[0], belt.items[1].tools[2]],
        },
      ]),
    /Remainder row/,
  );
});

test("filtering out every surviving tool leaves no load action", () => {
  const { belt, originalRows, provenance } = runSequence();
  const emptyToolProposal = recipientRemainderPositionMap(
    originalRows,
    belt.items,
    provenance.p1,
    [{ ...belt.items[1], tools: [] }],
  );
  assert.equal(emptyToolProposal.canLoad, false);
  assert.ok(
    emptyToolProposal.rows.every((row) => row.remainingPosition === null),
  );
});
