import test from "node:test";
import assert from "node:assert/strict";
import { projectImportRows } from "../packages/core/src/import-preview.ts";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  SERVER_OFFER_REVIEW_ACTION,
  serverOfferFieldName,
} from "../packages/picker/src/server-offer-details.ts";
import { buildServerOfferImportCrosswalk } from "../packages/picker/src/server-offer-import-crosswalk.ts";
import { serverOfferRemainderPreview } from "../packages/picker/src/server-offer-remainder-preview.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const FP_SEARCH_EXISTING = `sha256:${"1".repeat(64)}`;
const FP_READ = `sha256:${"2".repeat(64)}`;
const FP_SEARCH_PKG = `sha256:${"3".repeat(64)}`;
const FP_EXPORT = `sha256:${"4".repeat(64)}`;
const FP_SEARCH_URL = `sha256:${"5".repeat(64)}`;
const FP_FETCH = `sha256:${"6".repeat(64)}`;

const EXISTING_KNOWN = {
  server: "existing-srv",
  package: "npm:@example-org/existing@1.0.0",
};
const PKG_KNOWN = {
  server: "pkg-srv",
  package: "npm:@example-org/pkg-tools@1.2.3",
};
const URL_KNOWN = {
  server: "url-srv",
  url: "https://tools.example.test/mcp",
};

function makeSkill(name) {
  return {
    kind: "skill",
    name,
    repo: "github.com/example-org/skills",
    path: `skills/${name}`,
    commit: COMMIT,
  };
}

function makeBelt() {
  return {
    format_version: 1,
    name: "crosswalk-after-declines",
    version: "1.0.0",
    description: "Synthetic offline belt with repeated tool names.",
    items: [
      {
        kind: "tool",
        server: "existing-srv",
        package: "npm:@example-org/existing@1.0.0",
        tools: [
          { name: "search", fingerprint: FP_SEARCH_EXISTING },
          { name: "read_file", fingerprint: FP_READ },
        ],
      },
      makeSkill("bridge-check"),
      {
        kind: "tool",
        server: "pkg-srv",
        package: "npm:@example-org/pkg-tools@1.2.3",
        tools: [
          { name: "search", fingerprint: FP_SEARCH_PKG },
          { name: "export_report", fingerprint: FP_EXPORT },
        ],
      },
      makeSkill("notes-guide"),
      {
        kind: "tool",
        server: "url-srv",
        url: "https://tools.example.test/mcp",
        tools: [
          { name: "search", fingerprint: FP_SEARCH_URL },
          { name: "fetch_status", fingerprint: FP_FETCH },
        ],
      },
    ],
  };
}

function makePreview(belt) {
  return {
    status: "preview",
    belt,
    text: "synthetic: true\n",
    description: belt.description ?? null,
    rows: projectImportRows(belt),
  };
}

function buildPlan(belt, known) {
  const servers = belt.items
    .filter((item) => item.kind === "tool")
    .map(({ server, package: pkg, url, tools }) => ({
      server,
      package: pkg,
      url,
      tools,
    }));
  return planServerOffers(servers, known);
}

function offerValues(choiceMap) {
  const values = { action: [SERVER_OFFER_REVIEW_ACTION] };
  for (const [index, choice] of Object.entries(choiceMap)) {
    values[serverOfferFieldName(Number(index))] = [choice];
  }
  return values;
}

/** Map each belt itemIndex for a server or skill to the crosswalk rows that originated from it. */
function rowIndexesByItem(belt) {
  const map = new Map();
  let rowIndex = 0;
  for (let itemIndex = 0; itemIndex < belt.items.length; itemIndex += 1) {
    const item = belt.items[itemIndex];
    if (item.kind === "skill") {
      map.set(itemIndex, [rowIndex]);
      rowIndex += 1;
    } else {
      const indexes = [];
      for (const _tool of item.tools) {
        indexes.push(rowIndex);
        rowIndex += 1;
      }
      map.set(itemIndex, indexes);
    }
  }
  return map;
}

/** Verify crosswalk rows agree with preview outcomes for every surviving, excluded, and pending entry. */
function assertCrosswalkMatchesPreview(belt, crosswalk, remainderPreview) {
  assert.equal(crosswalk.proposedOnly, true);
  assert.equal(crosswalk.readOnly, true);
  assert.equal(crosswalk.approval, "none");
  assert.equal(crosswalk.exposesAction, false);
  assert.equal(crosswalk.requiresFreshReview, false);
  assert.deepEqual(crosswalk.issues, []);

  assert.equal(remainderPreview.status, "proposed");
  assert.equal(remainderPreview.proposedOnly, true);

  const byItem = rowIndexesByItem(belt);
  const choiceByOfferIndex = new Map(
    remainderPreview.choices.map((choice) => [choice.index, choice]),
  );

  // Every skill row in the crosswalk survives in preview.skills at its original itemIndex.
  const skillKeysFromCrosswalk = crosswalk.skillRows.map((row) => ({
    name: row.name,
    rowIndex: row.rowIndex,
    rowNumber: row.rowNumber,
  }));
  const skillKeysFromPreview = remainderPreview.skills.map((skill) => {
    const [rowIndex] = byItem.get(skill.itemIndex);
    return { name: skill.name, rowIndex, rowNumber: rowIndex + 1 };
  });
  assert.deepEqual(skillKeysFromPreview, skillKeysFromCrosswalk);

  // Map available tools back to their exact crosswalk row positions.
  const presentRowKeys = crosswalk.toolRows
    .filter((row) => row.status.kind === "present")
    .map((row) => `${row.rowIndex}:${row.server}:${row.tool}`);
  const availableRowKeys = remainderPreview.available.map((entry) => {
    const item = belt.items[entry.itemIndex];
    const toolOffset = item.tools.findIndex((t) => t.name === entry.tool);
    const rowIndex = byItem.get(entry.itemIndex)[toolOffset];
    return `${rowIndex}:${entry.server}:${entry.tool}`;
  });
  assert.deepEqual(availableRowKeys, presentRowKeys);

  // Every offer row in the crosswalk maps to the bucket matching its choice decision.
  for (const row of crosswalk.toolRows) {
    if (
      row.status.kind !== "package-offer" &&
      row.status.kind !== "address-offer"
    ) {
      continue;
    }
    const choice = choiceByOfferIndex.get(row.status.offerIndex);
    assert.ok(choice, `missing choice for offer ${row.status.offerIndex}`);
    assert.equal(choice.server, row.server);

    const inAvailable = remainderPreview.available.some(
      (entry) => entry.server === row.server && entry.tool === row.tool,
    );
    const inExcluded = remainderPreview.excluded.some(
      (entry) =>
        entry.server === row.server &&
        entry.reason === "refused" &&
        entry.tools.includes(row.tool),
    );
    const inPending = remainderPreview.pending.some(
      (entry) =>
        entry.server === row.server &&
        entry.status === "unanswered" &&
        entry.tools.includes(row.tool),
    );
    const inNeedsSetup = remainderPreview.needsSetup.some(
      (entry) =>
        entry.server === row.server &&
        entry.status === "needs-setup" &&
        entry.installed === false &&
        entry.tools.includes(row.tool),
    );

    assert.equal(inAvailable, false);
    if (choice.decision === "refuse") {
      assert.equal(inExcluded, true);
      assert.equal(inPending, false);
      assert.equal(inNeedsSetup, false);
    } else if (choice.decision === "unanswered") {
      assert.equal(inExcluded, false);
      assert.equal(inPending, true);
      assert.equal(inNeedsSetup, false);
    } else {
      assert.equal(inExcluded, false);
      assert.equal(inPending, false);
      assert.equal(inNeedsSetup, true);
    }
  }
}

test("crosswalk row positions agree with remainder preview after declining one, leaving one unanswered, and declining both", () => {
  const belt = makeBelt();
  const originalBelt = structuredClone(belt);
  const importPreview = makePreview(belt);
  const originalPreview = structuredClone(importPreview);
  const known = [EXISTING_KNOWN];
  const originalKnown = structuredClone(known);
  const plan = buildPlan(belt, known);
  const originalPlan = structuredClone(plan);

  const crosswalk = buildServerOfferImportCrosswalk(importPreview, plan, known);
  assert.deepEqual(
    crosswalk.rows.map((row) => [
      row.rowIndex,
      row.rowNumber,
      row.kind,
      row.kind === "skill" ? row.name : `${row.server}:${row.tool}`,
      row.kind === "skill" ? row.status : row.status.kind,
    ]),
    [
      [0, 1, "tool", "existing-srv:search", "present"],
      [1, 2, "tool", "existing-srv:read_file", "present"],
      [2, 3, "skill", "bridge-check", "skill"],
      [3, 4, "tool", "pkg-srv:search", "package-offer"],
      [4, 5, "tool", "pkg-srv:export_report", "package-offer"],
      [5, 6, "skill", "notes-guide", "skill"],
      [6, 7, "tool", "url-srv:search", "address-offer"],
      [7, 8, "tool", "url-srv:fetch_status", "address-offer"],
    ],
  );
  assert.equal(crosswalk.toolRows[2].status.offerIndex, 0);
  assert.equal(crosswalk.toolRows[4].status.offerIndex, 1);

  const crosswalkHtml = renderPage(crosswalk.view);
  assert.doesNotMatch(crosswalkHtml, /<form\b|<button\b|<input\b|<a\b/i);

  // 1. Decline package offer (offer 0), leave address offer (offer 1) unanswered by omission.
  const declineFirst = serverOfferRemainderPreview({
    belt,
    known,
    values: offerValues({ 0: "refuse" }),
  });
  assertCrosswalkMatchesPreview(belt, crosswalk, declineFirst);
  assert.deepEqual(declineFirst.available, [
    { itemIndex: 0, server: "existing-srv", tool: "search" },
    { itemIndex: 0, server: "existing-srv", tool: "read_file" },
  ]);
  assert.deepEqual(
    declineFirst.skills.map((s) => [s.itemIndex, s.name]),
    [
      [1, "bridge-check"],
      [3, "notes-guide"],
    ],
  );
  assert.deepEqual(
    declineFirst.excluded.map((e) => [
      e.itemIndex,
      e.server,
      e.reason,
      e.tools,
    ]),
    [[2, "pkg-srv", "refused", ["search", "export_report"]]],
  );
  assert.deepEqual(
    declineFirst.pending.map((p) => [p.itemIndex, p.server, p.status, p.tools]),
    [[4, "url-srv", "unanswered", ["search", "fetch_status"]]],
  );
  assert.deepEqual(declineFirst.needsSetup, []);
  assert.equal(declineFirst.emptyRemainder, false);
  assert.deepEqual(
    declineFirst.choices.map((c) => [c.index, c.server, c.decision]),
    [
      [0, "pkg-srv", "refuse"],
      [1, "url-srv", "unanswered"],
    ],
  );
  const declineFirstHtml = renderPage(declineFirst.view);
  assert.match(declineFirstHtml, /Waiting for an answer/);
  assert.match(declineFirstHtml, /Excluded tools/);

  // 2. Decline address offer (offer 1), leave package offer (offer 0) unanswered by omission.
  const declineSecond = serverOfferRemainderPreview({
    belt,
    known,
    values: offerValues({ 1: "refuse" }),
  });
  assertCrosswalkMatchesPreview(belt, crosswalk, declineSecond);
  assert.deepEqual(declineSecond.available, [
    { itemIndex: 0, server: "existing-srv", tool: "search" },
    { itemIndex: 0, server: "existing-srv", tool: "read_file" },
  ]);
  assert.deepEqual(
    declineSecond.excluded.map((e) => [
      e.itemIndex,
      e.server,
      e.reason,
      e.tools,
    ]),
    [[4, "url-srv", "refused", ["search", "fetch_status"]]],
  );
  assert.deepEqual(
    declineSecond.pending.map((p) => [
      p.itemIndex,
      p.server,
      p.status,
      p.tools,
    ]),
    [[2, "pkg-srv", "unanswered", ["search", "export_report"]]],
  );
  assert.deepEqual(
    declineSecond.choices.map((c) => [c.index, c.server, c.decision]),
    [
      [0, "pkg-srv", "unanswered"],
      [1, "url-srv", "refuse"],
    ],
  );

  // 3. Decline both proposals; known server and interleaved skills survive in original order.
  const declineBoth = serverOfferRemainderPreview({
    belt,
    known,
    values: offerValues({ 0: "refuse", 1: "refuse" }),
  });
  assertCrosswalkMatchesPreview(belt, crosswalk, declineBoth);
  assert.deepEqual(declineBoth.available, [
    { itemIndex: 0, server: "existing-srv", tool: "search" },
    { itemIndex: 0, server: "existing-srv", tool: "read_file" },
  ]);
  assert.deepEqual(
    declineBoth.excluded.map((e) => [e.itemIndex, e.server, e.reason, e.tools]),
    [
      [2, "pkg-srv", "refused", ["search", "export_report"]],
      [4, "url-srv", "refused", ["search", "fetch_status"]],
    ],
  );
  assert.deepEqual(declineBoth.pending, []);
  assert.deepEqual(declineBoth.needsSetup, []);
  assert.equal(declineBoth.emptyRemainder, false);
  assert.deepEqual(
    declineBoth.remainder.items.map((item) =>
      item.kind === "skill" ? `skill:${item.name}` : `server:${item.server}`,
    ),
    ["server:existing-srv", "skill:bridge-check", "skill:notes-guide"],
  );

  // No inputs mutated across any preview.
  assert.deepEqual(belt, originalBelt);
  assert.deepEqual(importPreview, originalPreview);
  assert.deepEqual(known, originalKnown);
  assert.deepEqual(plan, originalPlan);
});

test("rebuilding the plan after changing known inventory keeps crosswalk and preview aligned", () => {
  const belt = makeBelt();
  const importPreview = makePreview(belt);
  const initialKnown = [EXISTING_KNOWN];
  const initialPlan = buildPlan(belt, initialKnown);

  // Inventory gains pkg-srv: the old plan is now stale and must not be reused.
  const updatedKnown = [EXISTING_KNOWN, PKG_KNOWN];
  const staleCrosswalk = buildServerOfferImportCrosswalk(
    importPreview,
    initialPlan,
    updatedKnown,
  );
  assert.equal(staleCrosswalk.requiresFreshReview, true);
  assert.equal(staleCrosswalk.counts.inconsistent, 2);
  assert.deepEqual(
    staleCrosswalk.toolRows
      .filter((row) => row.status.kind === "inconsistent")
      .map((row) => row.rowIndex),
    [3, 4],
  );

  // Rebuild the plan for updatedKnown: only url-srv remains an offer (offerIndex 0).
  const rebuiltPlan = buildPlan(belt, updatedKnown);
  const rebuiltCrosswalk = buildServerOfferImportCrosswalk(
    importPreview,
    rebuiltPlan,
    updatedKnown,
  );
  assert.deepEqual(
    rebuiltCrosswalk.toolRows.map((row) => [
      row.rowIndex,
      row.server,
      row.tool,
      row.status.kind,
    ]),
    [
      [0, "existing-srv", "search", "present"],
      [1, "existing-srv", "read_file", "present"],
      [3, "pkg-srv", "search", "present"],
      [4, "pkg-srv", "export_report", "present"],
      [6, "url-srv", "search", "address-offer"],
      [7, "url-srv", "fetch_status", "address-offer"],
    ],
  );

  const unansweredUrl = serverOfferRemainderPreview({
    belt,
    known: updatedKnown,
    values: offerValues({}),
  });
  assertCrosswalkMatchesPreview(belt, rebuiltCrosswalk, unansweredUrl);
  assert.deepEqual(unansweredUrl.available, [
    { itemIndex: 0, server: "existing-srv", tool: "search" },
    { itemIndex: 0, server: "existing-srv", tool: "read_file" },
    { itemIndex: 2, server: "pkg-srv", tool: "search" },
    { itemIndex: 2, server: "pkg-srv", tool: "export_report" },
  ]);
  assert.deepEqual(unansweredUrl.excluded, []);
  assert.deepEqual(
    unansweredUrl.pending.map((p) => [
      p.itemIndex,
      p.server,
      p.status,
      p.tools,
    ]),
    [[4, "url-srv", "unanswered", ["search", "fetch_status"]]],
  );

  const declinedUrl = serverOfferRemainderPreview({
    belt,
    known: updatedKnown,
    values: offerValues({ 0: "refuse" }),
  });
  assertCrosswalkMatchesPreview(belt, rebuiltCrosswalk, declinedUrl);
  assert.deepEqual(declinedUrl.available, [
    { itemIndex: 0, server: "existing-srv", tool: "search" },
    { itemIndex: 0, server: "existing-srv", tool: "read_file" },
    { itemIndex: 2, server: "pkg-srv", tool: "search" },
    { itemIndex: 2, server: "pkg-srv", tool: "export_report" },
  ]);
  assert.deepEqual(
    declinedUrl.excluded.map((e) => [e.itemIndex, e.server, e.reason, e.tools]),
    [[4, "url-srv", "refused", ["search", "fetch_status"]]],
  );
  assert.deepEqual(declinedUrl.pending, []);

  // Swap inventory again: only url-srv is known; existing-srv and pkg-srv are now offered.
  const swappedKnown = [URL_KNOWN];
  const swappedPlan = buildPlan(belt, swappedKnown);
  const swappedCrosswalk = buildServerOfferImportCrosswalk(
    importPreview,
    swappedPlan,
    swappedKnown,
  );
  const swappedDeclineBoth = serverOfferRemainderPreview({
    belt,
    known: swappedKnown,
    values: offerValues({ 0: "refuse", 1: "refuse" }),
  });
  assertCrosswalkMatchesPreview(belt, swappedCrosswalk, swappedDeclineBoth);
  assert.deepEqual(swappedDeclineBoth.available, [
    { itemIndex: 4, server: "url-srv", tool: "search" },
    { itemIndex: 4, server: "url-srv", tool: "fetch_status" },
  ]);
  assert.deepEqual(
    swappedDeclineBoth.excluded.map((e) => [
      e.itemIndex,
      e.server,
      e.reason,
      e.tools,
    ]),
    [
      [0, "existing-srv", "refused", ["search", "read_file"]],
      [2, "pkg-srv", "refused", ["search", "export_report"]],
    ],
  );
  assert.deepEqual(
    swappedDeclineBoth.skills.map((s) => [s.itemIndex, s.name]),
    [
      [1, "bridge-check"],
      [3, "notes-guide"],
    ],
  );
});

test("keeps unanswered choices distinct from add and refuse decisions", () => {
  const belt = makeBelt();
  const importPreview = makePreview(belt);
  const known = [EXISTING_KNOWN];
  const plan = buildPlan(belt, known);
  const crosswalk = buildServerOfferImportCrosswalk(importPreview, plan, known);

  const mixed = serverOfferRemainderPreview({
    belt,
    known,
    values: offerValues({ 0: "add" }),
  });
  assertCrosswalkMatchesPreview(belt, crosswalk, mixed);
  assert.deepEqual(
    mixed.choices.map((c) => [c.index, c.server, c.decision]),
    [
      [0, "pkg-srv", "add"],
      [1, "url-srv", "unanswered"],
    ],
  );
  assert.equal(mixed.excluded.length, 0);
  assert.deepEqual(
    mixed.needsSetup.map((entry) => [
      entry.itemIndex,
      entry.server,
      entry.status,
      entry.installed,
      entry.tools,
    ]),
    [[2, "pkg-srv", "needs-setup", false, ["search", "export_report"]]],
  );
  assert.deepEqual(
    mixed.pending.map((entry) => [
      entry.itemIndex,
      entry.server,
      entry.status,
      entry.tools,
    ]),
    [[4, "url-srv", "unanswered", ["search", "fetch_status"]]],
  );

  // Neither the "add" proposal nor the unanswered offer grants availability.
  assert.deepEqual(mixed.available, [
    { itemIndex: 0, server: "existing-srv", tool: "search" },
    { itemIndex: 0, server: "existing-srv", tool: "read_file" },
  ]);

  // Passing literal "unanswered" as a form value is rejected as invalid, not treated as a decision.
  const literalUnanswered = serverOfferRemainderPreview({
    belt,
    known,
    values: offerValues({ 0: "unanswered", 1: "refuse" }),
  });
  assert.equal(literalUnanswered.status, "invalid");
  assert.equal(literalUnanswered.proposedOnly, true);
  assert.deepEqual(
    literalUnanswered.choices.map((c) => [c.index, c.server, c.decision]),
    [
      [0, "pkg-srv", "unanswered"],
      [1, "url-srv", "refuse"],
    ],
  );
});
