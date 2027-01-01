import test from "node:test";
import assert from "node:assert/strict";
import {
  checkAvailability,
  chooseItems,
} from "../packages/core/src/unavailable-items.ts";
import { reviewRecipientRemainderProvenance } from "../packages/core/src/recipient-remainder-provenance.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { RECIPIENT_CHOICE_ACTION } from "../packages/picker/src/recipient-choice-screen.ts";
import {
  buildRecipientImportRowStatus,
  readRecipientImportRowStatusAction,
  recheckRecipientImportRowStatusAction,
  recipientImportRowStatusView,
} from "../packages/picker/src/recipient-import-row-status.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const FP_1 =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";
const FP_2 =
  "sha256:2222222222222222222222222222222222222222222222222222222222222222";
const FP_3 =
  "sha256:3333333333333333333333333333333333333333333333333333333333333333";
const FP_4 =
  "sha256:4444444444444444444444444444444444444444444444444444444444444444";

function deepFreeze(value) {
  if (value !== null && typeof value === "object") {
    Object.freeze(value);
    for (const child of Object.values(value)) {
      deepFreeze(child);
    }
  }
  return value;
}

function makeSkill(name, repo, path, commit, foundOn) {
  const item = { kind: "skill", name, repo, path, commit };
  if (foundOn !== undefined) {
    item.found_on = foundOn;
  }
  return item;
}

function makeToolServer(server, tools, address = {}) {
  return {
    kind: "tool",
    server,
    ...address,
    tools,
  };
}

function makePreview(items) {
  const rows = [];
  for (const item of items) {
    if (item.kind === "skill") {
      rows.push({
        kind: "skill",
        name: item.name,
        provider: item.repo.split("/")[1] ?? "",
        repo: item.repo,
        path: item.path,
        commit: item.commit,
      });
    } else {
      const address = item.package ?? item.url ?? null;
      for (const tool of item.tools) {
        rows.push({
          kind: "tool",
          server: item.server,
          tool: tool.name,
          fingerprint: tool.fingerprint,
          address,
        });
      }
    }
  }
  return {
    status: "preview",
    belt: {
      format_version: 1,
      name: "shared-name-recovery-belt",
      version: "1.0.0",
      description: "Synthetic preview with shared skill and tool names.",
      license: "CC-BY-4.0",
      tasks: ["verify row status against remainder provenance"],
      category: "testing-and-quality",
      items,
    },
    text: "synthetic-fixture-yaml",
    description: "Synthetic preview with shared skill and tool names.",
    rows,
  };
}

function buildFixturePreview() {
  const items = [
    // Shares the name "audit-check" with a tool on local-alpha.
    // Shares discovery site "skills.sh" with surviving-notes.
    makeSkill(
      "audit-check",
      "github.com/example-org/private-skills",
      "skills/audit-check",
      COMMIT_A,
      ["skills.sh", "skillsmp"],
    ),
    // Losing this one server removes 3 displayed rows (1 belt entry, 3 tools).
    makeToolServer("local-alpha", [
      { name: "audit-check", fingerprint: FP_1 },
      { name: "scan_files", fingerprint: FP_2 },
      { name: "export_report", fingerprint: FP_3 },
    ]),
    // Repeated discovery site "skills.sh" within and across entries.
    makeSkill(
      "surviving-notes",
      "github.com/example-org/open-skills",
      "skills/surviving-notes",
      COMMIT_B,
      ["skills.sh", "lobehub", "skills.sh"],
    ),
    // Second server that remains usable throughout recovery walkthrough.
    makeToolServer("local-beta", [
      { name: "verify_index", fingerprint: FP_4 },
      { name: "summarize_diff", fingerprint: FP_2 },
    ]),
  ];
  return deepFreeze(makePreview(items));
}

function makeFacts({ repo = {}, servers = {} } = {}) {
  return {
    repoAccess: (name) => (name in repo ? repo[name] : "readable"),
    serverPresent: (name) => (name in servers ? servers[name] : true),
  };
}

function choiceValues(reviewId, choice) {
  return {
    action: [RECIPIENT_CHOICE_ACTION],
    reviewId: [reviewId],
    choice: [choice],
  };
}

function reconcileReasonsWithOriginalRows(rowReview, provenance, items) {
  const unavailableRows = rowReview.rows.filter(
    (row) => row.status === "unavailable",
  );
  const unavailableRowByKey = new Map();
  for (const row of unavailableRows) {
    const key =
      row.kind === "skill"
        ? `skill:${row.itemIndex}`
        : `tool:${row.itemIndex}:${row.tool}`;
    unavailableRowByKey.set(key, row);
  }

  let expectedUnavailableRowCount = 0;
  for (const entry of provenance.excluded) {
    const original = items[entry.itemIndex];
    assert.ok(original, `missing original item at index ${entry.itemIndex}`);
    assert.equal(entry.kind, original.kind);

    if (original.kind === "skill") {
      expectedUnavailableRowCount += 1;
      const row = unavailableRowByKey.get(`skill:${entry.itemIndex}`);
      assert.ok(row, `missing unavailable skill row for ${entry.itemIndex}`);
      assert.equal(row.name, original.name);
      assert.equal(row.repo, original.repo);
      assert.equal(row.path, original.path);
      assert.equal(row.commit, original.commit);
      assert.equal(row.reason, entry.reason);
      assert.equal(entry.label, original.name);
      assert.equal(entry.repo, original.repo);
      assert.equal(entry.path, original.path);
      assert.equal(entry.commit, original.commit);
      assert.deepEqual(entry.foundOn, original.found_on);
    } else {
      assert.equal(entry.server, original.server);
      assert.equal(entry.label, original.server);
      assert.deepEqual(entry.tools, original.tools);
      for (const tool of original.tools) {
        expectedUnavailableRowCount += 1;
        const row = unavailableRowByKey.get(
          `tool:${entry.itemIndex}:${tool.name}`,
        );
        assert.ok(
          row,
          `missing unavailable tool row for ${entry.itemIndex}:${tool.name}`,
        );
        assert.equal(row.server, original.server);
        assert.equal(row.tool, tool.name);
        assert.equal(row.fingerprint, tool.fingerprint);
        assert.equal(row.reason, entry.reason);
      }
    }
  }

  assert.equal(unavailableRows.length, expectedUnavailableRowCount);
  assert.equal(rowReview.counts.unavailableRows, expectedUnavailableRowCount);
  assert.equal(rowReview.counts.omittedBeltEntries, provenance.excluded.length);
}

function reconcileRemainingWithChooseItems(provenance, items, facts, choice) {
  const availability = checkAvailability(items, facts);
  const directChoice = chooseItems(availability, choice);

  assert.deepEqual(provenance.choices, availability.choices);
  assert.equal(directChoice.status, "continue");
  assert.equal(provenance.status, "proposed");
  assert.equal(provenance.proposedOnly, true);
  assert.equal(provenance.setupPerformed, false);
  assert.equal(provenance.downloadPerformed, false);
  assert.deepEqual(provenance.proposedItems, directChoice.items);
  assert.equal(provenance.remaining.length, directChoice.items.length);

  for (let i = 0; i < directChoice.items.length; i += 1) {
    const actual = directChoice.items[i];
    const recorded = provenance.remaining[i];
    assert.equal(recorded.kind, actual.kind);
    assert.deepEqual(items[recorded.itemIndex], actual);

    if (actual.kind === "skill") {
      assert.equal(recorded.name, actual.name);
      assert.equal(recorded.repo, actual.repo);
      assert.equal(recorded.path, actual.path);
      assert.equal(recorded.commit, actual.commit);
      assert.deepEqual(recorded.foundOn, actual.found_on);
    } else {
      assert.equal(recorded.server, actual.server);
      assert.deepEqual(recorded.tools, actual.tools);
      const hasAddress =
        actual.package !== undefined || actual.url !== undefined;
      assert.equal(
        recorded.source,
        hasAddress ? "addressed-pending-review" : "local-present",
      );
    }
  }
}

test("simultaneous failures, skill-only recovery, and server recovery stay reconciled without loading", () => {
  const preview = buildFixturePreview();
  const items = preview.belt.items;
  const snapshot = JSON.stringify(preview);

  // Stage 1: simultaneous failures (private skill + local-alpha missing).
  const stage1Facts = makeFacts({
    repo: {
      "github.com/example-org/private-skills": "no-access",
      "github.com/example-org/open-skills": "readable",
    },
    servers: {
      "local-alpha": false,
      "local-beta": true,
    },
  });

  const stage1Rows = buildRecipientImportRowStatus(preview, stage1Facts);
  const stage1Prov = reviewRecipientRemainderProvenance({
    items,
    facts: stage1Facts,
    choice: "load-rest",
  });

  assert.deepEqual(stage1Rows.availability.choices, ["load-rest", "cancel"]);
  assert.deepEqual(stage1Rows.counts, {
    totalRows: 7,
    availableRows: 3,
    unavailableRows: 4,
    totalBeltEntries: 4,
    remainingBeltEntries: 2,
    omittedBeltEntries: 2,
    omittedSkills: 1,
    omittedServers: 1,
    affectedTools: 3,
    remainingTools: 2,
  });

  // Confirm skill and tool sharing "audit-check" stay distinct in row order.
  assert.deepEqual(
    stage1Rows.rows.map((row) => [
      row.rowPosition,
      row.kind,
      row.kind === "skill" ? row.name : `${row.server}:${row.tool}`,
      row.status,
      row.reason,
    ]),
    [
      [1, "skill", "audit-check", "unavailable", "repo-no-access"],
      [
        2,
        "tool",
        "local-alpha:audit-check",
        "unavailable",
        "server-without-address",
      ],
      [
        3,
        "tool",
        "local-alpha:scan_files",
        "unavailable",
        "server-without-address",
      ],
      [
        4,
        "tool",
        "local-alpha:export_report",
        "unavailable",
        "server-without-address",
      ],
      [5, "skill", "surviving-notes", "available", null],
      [6, "tool", "local-beta:verify_index", "available", null],
      [7, "tool", "local-beta:summarize_diff", "available", null],
    ],
  );

  for (const row of stage1Rows.rows.slice(1, 4)) {
    assert.match(
      row.sharedServerExplanation ?? "",
      /Shares missing server "local-alpha" \(3 tools from one belt entry: audit-check, scan_files, export_report\)\./,
    );
  }
  assert.equal(stage1Rows.rows[5].sharedServerExplanation, null);
  assert.equal(stage1Rows.rows[6].sharedServerExplanation, null);

  reconcileReasonsWithOriginalRows(stage1Rows, stage1Prov, items);
  reconcileRemainingWithChooseItems(
    stage1Prov,
    items,
    stage1Facts,
    "load-rest",
  );

  // load-all must be refused when items are excluded.
  const refusedLoadAll = reviewRecipientRemainderProvenance({
    items,
    facts: stage1Facts,
    choice: "load-all",
  });
  assert.equal(refusedLoadAll.status, "needs-choice");
  assert.deepEqual(refusedLoadAll.proposedItems, []);
  assert.deepEqual(refusedLoadAll.remaining, []);

  // HTML summary distinguishes omitted belt entries (2) from affected tools (3).
  const stage1Html = renderPage(recipientImportRowStatusView(stage1Rows));
  assert.match(
    stage1Html,
    /Omitted 2 belt entries \(1 skill, 1 server\) affecting 3 tools; 2 belt entries \(3 displayed rows\) remain available\./,
  );

  // Stage 2: skill alone recovers while local-alpha remains absent.
  const stage2Facts = makeFacts({
    repo: {
      "github.com/example-org/private-skills": "readable",
      "github.com/example-org/open-skills": "readable",
    },
    servers: {
      "local-alpha": false,
      "local-beta": true,
    },
  });

  const stage2Recheck = recheckRecipientImportRowStatusAction(
    choiceValues(stage1Rows.choiceReview.reviewId, "load-rest"),
    stage1Rows,
    preview,
    stage2Facts,
  );
  assert.equal(stage2Recheck.status, "refreshed");
  assert.equal(stage2Recheck.reason, "availability-changed");
  assert.deepEqual(stage2Recheck.items, []);

  const stage2Rows = stage2Recheck.review;
  const stage2Prov = reviewRecipientRemainderProvenance({
    items,
    facts: stage2Facts,
    choice: "load-rest",
  });

  assert.deepEqual(stage2Rows.counts, {
    totalRows: 7,
    availableRows: 4,
    unavailableRows: 3,
    totalBeltEntries: 4,
    remainingBeltEntries: 3,
    omittedBeltEntries: 1,
    omittedSkills: 0,
    omittedServers: 1,
    affectedTools: 3,
    remainingTools: 2,
  });
  assert.equal(stage2Rows.rows[0].status, "available");
  assert.equal(stage2Rows.rows[0].reason, null);
  assert.deepEqual(stage2Prov.remaining[0].foundOn, ["skills.sh", "skillsmp"]);
  assert.deepEqual(stage2Prov.remaining[1].foundOn, [
    "skills.sh",
    "lobehub",
    "skills.sh",
  ]);
  assert.equal(stage2Prov.remaining[2].server, "local-beta");

  reconcileReasonsWithOriginalRows(stage2Rows, stage2Prov, items);
  reconcileRemainingWithChooseItems(
    stage2Prov,
    items,
    stage2Facts,
    "load-rest",
  );

  const stage2Action = readRecipientImportRowStatusAction(
    choiceValues(stage2Rows.choiceReview.reviewId, "load-rest"),
    stage2Rows,
  );
  assert.equal(stage2Action.status, "continue");
  assert.deepEqual(stage2Action.items, stage2Prov.proposedItems);

  // Stage 3: local-alpha recovers as well.
  const stage3Facts = makeFacts({
    repo: {
      "github.com/example-org/private-skills": "readable",
      "github.com/example-org/open-skills": "readable",
    },
    servers: {
      "local-alpha": true,
      "local-beta": true,
    },
  });

  const stage3Recheck = recheckRecipientImportRowStatusAction(
    choiceValues(stage2Rows.choiceReview.reviewId, "load-rest"),
    stage2Rows,
    preview,
    stage3Facts,
  );
  assert.equal(stage3Recheck.status, "refreshed");
  assert.equal(stage3Recheck.reason, "availability-changed");
  assert.deepEqual(stage3Recheck.items, []);

  const stage3Rows = stage3Recheck.review;
  const stage3Prov = reviewRecipientRemainderProvenance({
    items,
    facts: stage3Facts,
    choice: "load-all",
  });

  assert.deepEqual(stage3Rows.availability.choices, ["load-all", "cancel"]);
  assert.deepEqual(stage3Rows.counts, {
    totalRows: 7,
    availableRows: 7,
    unavailableRows: 0,
    totalBeltEntries: 4,
    remainingBeltEntries: 4,
    omittedBeltEntries: 0,
    omittedSkills: 0,
    omittedServers: 0,
    affectedTools: 0,
    remainingTools: 5,
  });
  for (const row of stage3Rows.rows) {
    assert.equal(row.status, "available");
    assert.equal(row.reason, null);
    if (row.kind === "tool") {
      assert.equal(row.sharedServerExplanation, null);
    }
  }

  reconcileReasonsWithOriginalRows(stage3Rows, stage3Prov, items);
  reconcileRemainingWithChooseItems(stage3Prov, items, stage3Facts, "load-all");

  const stage3Action = readRecipientImportRowStatusAction(
    choiceValues(stage3Rows.choiceReview.reviewId, "load-all"),
    stage3Rows,
  );
  assert.equal(stage3Action.status, "continue");
  assert.deepEqual(stage3Action.items, stage3Prov.proposedItems);

  // Original frozen preview was never modified across all stages.
  assert.equal(JSON.stringify(preview), snapshot);
});

test("cancel returns nothing, skips access rechecks, and preserves excluded reasons", () => {
  const preview = buildFixturePreview();
  const items = preview.belt.items;
  const facts = makeFacts({
    repo: {
      "github.com/example-org/private-skills": "no-access",
      "github.com/example-org/open-skills": "readable",
    },
    servers: {
      "local-alpha": false,
      "local-beta": true,
    },
  });

  const rowReview = buildRecipientImportRowStatus(preview, facts);
  const cancelledRowAction = readRecipientImportRowStatusAction(
    choiceValues(rowReview.choiceReview.reviewId, "cancel"),
    rowReview,
  );
  assert.equal(cancelledRowAction.status, "cancelled");
  assert.deepEqual(cancelledRowAction.items, []);

  let accessChecks = 0;
  const cancelledRecheck = recheckRecipientImportRowStatusAction(
    choiceValues(rowReview.choiceReview.reviewId, "cancel"),
    rowReview,
    preview,
    {
      repoAccess: () => {
        accessChecks += 1;
        return "readable";
      },
      serverPresent: () => {
        accessChecks += 1;
        return true;
      },
    },
  );
  assert.equal(cancelledRecheck.status, "cancelled");
  assert.deepEqual(cancelledRecheck.items, []);
  assert.equal(accessChecks, 0);

  const cancelledProv = reviewRecipientRemainderProvenance({
    items,
    facts,
    choice: "cancel",
  });
  const directCancel = chooseItems(checkAvailability(items, facts), "cancel");
  assert.equal(cancelledProv.status, "cancelled");
  assert.equal(directCancel.status, "cancelled");
  assert.deepEqual(cancelledProv.proposedItems, []);
  assert.deepEqual(cancelledProv.remaining, []);
  assert.deepEqual(directCancel.items, []);
  reconcileReasonsWithOriginalRows(rowReview, cancelledProv, items);
});

test("no usable items offers only cancel and refuses load-rest while reconciling all four reason variants", () => {
  const preview = buildFixturePreview();
  const items = preview.belt.items;
  const facts = {
    repoAccess: (name) =>
      name === "github.com/example-org/private-skills"
        ? "no-access"
        : "unknown",
    serverPresent: (name) => {
      if (name === "local-alpha") return false;
      throw new Error("synthetic unchecked server presence");
    },
  };

  const rowReview = buildRecipientImportRowStatus(preview, facts);
  assert.deepEqual(rowReview.availability.choices, ["cancel"]);
  assert.deepEqual(rowReview.counts, {
    totalRows: 7,
    availableRows: 0,
    unavailableRows: 7,
    totalBeltEntries: 4,
    remainingBeltEntries: 0,
    omittedBeltEntries: 4,
    omittedSkills: 2,
    omittedServers: 2,
    affectedTools: 5,
    remainingTools: 0,
  });

  // Unchecked server rows report "unchecked" in their shared server explanation.
  assert.match(
    rowReview.rows[5].sharedServerExplanation ?? "",
    /Shares unchecked server "local-beta" \(2 tools from one belt entry: verify_index, summarize_diff\)\./,
  );
  assert.match(
    rowReview.rows[1].sharedServerExplanation ?? "",
    /Shares missing server "local-alpha" \(3 tools from one belt entry: audit-check, scan_files, export_report\)\./,
  );

  for (const choice of ["load-rest", "load-all"]) {
    const provRefused = reviewRecipientRemainderProvenance({
      items,
      facts,
      choice,
    });
    const directRefused = chooseItems(checkAvailability(items, facts), choice);
    assert.deepEqual(provRefused.choices, ["cancel"]);
    assert.equal(provRefused.status, "needs-choice");
    assert.equal(directRefused.status, "needs-choice");
    assert.deepEqual(provRefused.proposedItems, []);
    assert.deepEqual(provRefused.remaining, []);
    assert.deepEqual(directRefused.items, []);
    reconcileReasonsWithOriginalRows(rowReview, provRefused, items);
  }

  const cancelled = reviewRecipientRemainderProvenance({
    items,
    facts,
    choice: "cancel",
  });
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(cancelled.proposedItems, []);
  assert.deepEqual(cancelled.remaining, []);
  assert.deepEqual(
    cancelled.excluded.map((entry) => entry.reason),
    [
      "repo-no-access",
      "server-without-address",
      "repo-not-checked",
      "server-presence-not-checked",
    ],
  );
  reconcileReasonsWithOriginalRows(rowReview, cancelled, items);
});
