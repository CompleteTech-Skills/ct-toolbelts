import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  buildSearchRecoveryRowReceipt,
  searchViewWithRecoveryReceipt,
} from "../packages/picker/src/search-recovery-row-receipt.ts";

const makeRow = (overrides) => ({
  id: "skill-1",
  kind: "skill",
  name: "Lint helper",
  provider: "Org One",
  sources: ["skills.sh"],
  trust: "verified",
  scores: [{ source: "skills.sh", label: "Stars", value: 10, max: 100 }],
  ...overrides,
});

test("offline to partial recovery shows new results, retains current skip reasons, and preserves selection", () => {
  const saved = makeRow({
    id: "saved-1",
    name: "Saved lint",
    sources: ["cache"],
  });
  const fresh = makeRow({
    id: "fresh-1",
    name: "Fresh lint",
    sources: ["github"],
  });

  const previous = {
    state: "offline",
    text: "lint",
    rows: [saved],
    skipped: [
      { source: "github", reason: "offline", message: "Offline." },
      { source: "npm", reason: "offline", message: "Offline." },
    ],
    selectedIds: ["saved-1"],
  };

  const retryAt = Date.UTC(2026, 11, 31, 1, 30, 0);
  const current = {
    state: "results",
    text: "lint",
    rows: [saved, fresh],
    skipped: [
      {
        source: "npm",
        reason: "limit-reached",
        message: "Rate limit reached.",
        retryAt,
      },
    ],
    selectedIds: ["saved-1"],
  };

  const { receipt, view } = searchViewWithRecoveryReceipt(previous, current, [
    "npm",
    "github",
    "github",
  ]);

  assert.equal(receipt.status, "compared");
  assert.equal(receipt.returnedFromOffline, true);
  assert.deepEqual(receipt.retriedSources, ["github", "npm"]);
  assert.deepEqual(receipt.recoveredSources, ["github"]);
  assert.deepEqual(receipt.newResults, [
    {
      id: "fresh-1",
      name: "Fresh lint",
      kind: "skill",
      provider: "Org One",
      sources: ["github"],
    },
  ]);
  assert.deepEqual(receipt.existingRowsWithNewListings, []);
  assert.deepEqual(receipt.recoveredWithoutResults, []);
  assert.deepEqual(receipt.stillUnavailable, [
    {
      source: "npm",
      reason: "limit-reached",
      message: "Rate limit reached.",
      retryAt,
    },
  ]);
  assert.deepEqual(receipt.unrelatedAddedIds, []);

  assert.deepEqual(current.selectedIds, ["saved-1"]);
  const html = renderNodes(view.body);
  assert.match(html, /search-recovery-row-receipt/);
  assert.match(html, /Fresh lint \(id: fresh-1\) from github/);
  assert.match(
    html,
    /npm: Rate limit reached \(retry at 2026-12-31T01:30:00\.000Z\)/,
  );
  assert.match(html, /id="result-item-0"[^>]*checked/);
  assert.doesNotMatch(html, /id="result-item-1"[^>]*checked/);
  assert.match(view.announcement, /Recovered from offline\./);
  assert.match(view.announcement, /1 new result from retry/);
  assert.match(view.announcement, /1 retried source still unavailable/);
});

test("does not announce an offline recovery when no retried source recovered", () => {
  const previous = {
    state: "offline",
    text: "lint",
    rows: [],
    skipped: [{ source: "npm", reason: "offline", message: "Offline." }],
  };
  const current = {
    state: "results",
    text: "lint",
    rows: [],
    skipped: [],
  };

  const { receipt, view } = searchViewWithRecoveryReceipt(previous, current, [
    "github",
  ]);

  assert.equal(receipt.status, "compared");
  assert.deepEqual(receipt.recoveredSources, []);
  assert.deepEqual(receipt.notPreviouslySkipped, ["github"]);
  assert.equal(receipt.returnedFromOffline, false);
  assert.doesNotMatch(renderNodes(view.body), /Returned from offline/);
  assert.doesNotMatch(view.announcement, /Recovered from offline/);
  assert.equal(
    view.announcement,
    "0 results, 0 skipped sources. Retry did not change visible results.",
  );
  assert.doesNotMatch(view.announcement, /\.\./);
});

test("separates a newly failing retry from a source that remains unavailable", () => {
  const previous = {
    state: "results",
    text: "lint",
    rows: [makeRow({ id: "existing", sources: ["skills.sh"] })],
    skipped: [],
  };
  const current = {
    state: "results",
    text: "lint",
    rows: [makeRow({ id: "existing", sources: ["skills.sh"] })],
    skipped: [{ source: "github", reason: "timeout", message: "Timed out." }],
  };

  const { receipt, view } = searchViewWithRecoveryReceipt(previous, current, [
    "github",
  ]);

  assert.equal(receipt.status, "compared");
  assert.deepEqual(receipt.stillUnavailable, []);
  assert.deepEqual(receipt.newlyUnavailable, [
    { source: "github", reason: "timeout", message: "Timed out." },
  ]);
  assert.deepEqual(receipt.notPreviouslySkipped, []);
  const html = renderNodes(view.body);
  assert.match(html, /Unavailable after retry/);
  assert.match(html, /github: Timed out/);
  assert.doesNotMatch(html, /Still unavailable after retry/);
  assert.match(view.announcement, /1 retried source became unavailable/);
  assert.doesNotMatch(view.announcement, /still unavailable/);
});

test("merged duplicate distinguishes existing row that gained another listing from new results", () => {
  const previous = {
    state: "results",
    text: "format",
    rows: [makeRow({ id: "fmt-1", name: "Formatter", sources: ["skills.sh"] })],
    skipped: [{ source: "github", reason: "timeout", message: "Timed out." }],
  };
  const current = {
    state: "results",
    text: "format",
    rows: [
      makeRow({
        id: "fmt-1",
        name: "Formatter",
        sources: ["skills.sh", "github"],
      }),
    ],
    skipped: [],
  };

  const { receipt, view } = searchViewWithRecoveryReceipt(previous, current, [
    "github",
  ]);

  assert.equal(receipt.status, "compared");
  assert.deepEqual(receipt.newResults, []);
  assert.deepEqual(receipt.existingRowsWithNewListings, [
    {
      id: "fmt-1",
      name: "Formatter",
      kind: "skill",
      addedSources: ["github"],
    },
  ]);
  assert.deepEqual(receipt.recoveredWithoutResults, []);

  const html = renderNodes(view.body);
  assert.match(html, /Existing results that gained a listing/);
  assert.match(html, /Formatter \(id: fmt-1\) added github/);
  assert.doesNotMatch(html, /New results from retry/);
  assert.match(view.announcement, /1 existing row gained a listing/);
});

test("multiple recovered sources sharing one new result count that result once", () => {
  const previous = {
    state: "results",
    text: "audit",
    rows: [],
    skipped: [
      { source: "github", reason: "offline", message: "Offline." },
      { source: "npm", reason: "timeout", message: "Timed out." },
    ],
  };
  const current = {
    state: "results",
    text: "audit",
    rows: [
      makeRow({
        id: "audit-1",
        name: "Audit CLI",
        sources: ["npm", "github", "other"],
      }),
    ],
    skipped: [],
  };

  const { receipt, view } = searchViewWithRecoveryReceipt(previous, current, [
    "npm",
    "github",
  ]);

  assert.equal(receipt.status, "compared");
  assert.deepEqual(receipt.recoveredSources, ["github", "npm"]);
  assert.deepEqual(receipt.newResults, [
    {
      id: "audit-1",
      name: "Audit CLI",
      kind: "skill",
      provider: "Org One",
      sources: ["github", "npm"],
    },
  ]);
  assert.deepEqual(receipt.recoveredWithoutResults, []);

  const html = renderNodes(view.body);
  assert.match(html, /Audit CLI \(id: audit-1\) from github, npm/);
  assert.match(view.announcement, /1 new result from retry/);
});

test("repeated names remain distinct rows matched by id", () => {
  const previous = {
    state: "results",
    text: "helper",
    rows: [makeRow({ id: "helper-a", name: "Helper", sources: ["skills.sh"] })],
    skipped: [{ source: "github", reason: "error", message: "Failed." }],
  };
  const current = {
    state: "results",
    text: "helper",
    rows: [
      makeRow({ id: "helper-a", name: "Helper", sources: ["skills.sh"] }),
      makeRow({ id: "helper-b", name: "Helper", sources: ["github"] }),
    ],
    skipped: [],
  };

  const { receipt, view } = searchViewWithRecoveryReceipt(previous, current, [
    "github",
  ]);

  assert.equal(receipt.status, "compared");
  assert.deepEqual(receipt.newResults, [
    {
      id: "helper-b",
      name: "Helper",
      kind: "skill",
      provider: "Org One",
      sources: ["github"],
    },
  ]);
  assert.deepEqual(receipt.existingRowsWithNewListings, []);

  const html = renderNodes(view.body);
  assert.match(html, /Helper \(id: helper-b\) from github/);
});

test("empty recovery lists recovered source with no new results", () => {
  const existing = makeRow({
    id: "keep-1",
    name: "Keep me",
    sources: ["skills.sh"],
  });
  const previous = {
    state: "results",
    text: "rare",
    rows: [existing],
    skipped: [
      { source: "github", reason: "bad-response", message: "Bad JSON." },
    ],
  };
  const current = {
    state: "results",
    text: "rare",
    rows: [existing],
    skipped: [],
  };

  const { receipt, view } = searchViewWithRecoveryReceipt(previous, current, [
    "github",
  ]);

  assert.equal(receipt.status, "compared");
  assert.deepEqual(receipt.recoveredSources, ["github"]);
  assert.deepEqual(receipt.newResults, []);
  assert.deepEqual(receipt.existingRowsWithNewListings, []);
  assert.deepEqual(receipt.recoveredWithoutResults, ["github"]);
  assert.deepEqual(receipt.stillUnavailable, []);

  const html = renderNodes(view.body);
  assert.match(html, /Recovered sources with no new results/);
  assert.match(html, /<li>github<\/li>/);
  assert.match(view.announcement, /1 recovered source returned no new results/);
});

test("does not attribute unrelated row changes or non-previously-skipped sources to a retry", () => {
  const previous = {
    state: "results",
    text: "lint",
    rows: [makeRow({ id: "row-1", name: "One", sources: ["skills.sh"] })],
    skipped: [{ source: "github", reason: "offline", message: "Offline." }],
  };
  const current = {
    state: "results",
    text: "lint",
    rows: [
      makeRow({
        id: "row-1",
        name: "One",
        sources: ["skills.sh", "npm"],
        provider: "Changed Org",
      }),
      makeRow({ id: "row-2", name: "Unrelated", sources: ["npm"] }),
    ],
    skipped: [],
  };

  const { receipt, view } = searchViewWithRecoveryReceipt(previous, current, [
    "github",
    "skills.sh",
  ]);

  assert.equal(receipt.status, "compared");
  assert.deepEqual(receipt.recoveredSources, ["github"]);
  assert.deepEqual(receipt.notPreviouslySkipped, ["skills.sh"]);
  assert.deepEqual(receipt.newResults, []);
  assert.deepEqual(receipt.existingRowsWithNewListings, []);
  assert.deepEqual(receipt.recoveredWithoutResults, ["github"]);
  assert.deepEqual(receipt.unrelatedAddedIds, ["row-2"]);

  const html = renderNodes(view.body);
  assert.match(html, /Not previously skipped/);
  assert.match(html, /1 other row change was not attributed/);
});

test("announces unrelated added and removed rows instead of saying results were unchanged", () => {
  const empty = {
    state: "results",
    text: "lint",
    rows: [],
    skipped: [],
  };
  const withRow = {
    state: "results",
    text: "lint",
    rows: [makeRow({ id: "gh-1", sources: ["github"] })],
    skipped: [],
  };

  const added = searchViewWithRecoveryReceipt(empty, withRow, ["github"]);
  assert.equal(added.receipt.status, "compared");
  assert.deepEqual(added.receipt.unrelatedAddedIds, ["gh-1"]);
  assert.deepEqual(added.receipt.unrelatedRemovedIds, []);
  assert.match(
    added.view.announcement,
    /1 other row change not attributed to the retry/,
  );
  assert.doesNotMatch(
    added.view.announcement,
    /Retry did not change visible results/,
  );

  const removed = searchViewWithRecoveryReceipt(withRow, empty, ["github"]);
  assert.equal(removed.receipt.status, "compared");
  assert.deepEqual(removed.receipt.unrelatedAddedIds, []);
  assert.deepEqual(removed.receipt.unrelatedRemovedIds, ["gh-1"]);
  assert.match(
    removed.view.announcement,
    /1 other row change not attributed to the retry/,
  );
  assert.doesNotMatch(
    removed.view.announcement,
    /Retry did not change visible results/,
  );
});

test("reports when comparison is impossible because the query changed or states are non-comparable", () => {
  const previous = {
    state: "results",
    text: "lint",
    rows: [],
    skipped: [{ source: "github", reason: "offline", message: "Offline." }],
  };
  const changedQuery = {
    state: "results",
    text: "format",
    rows: [makeRow({ id: "fmt-1", name: "Fmt", sources: ["github"] })],
    skipped: [],
  };

  const diff = searchViewWithRecoveryReceipt(previous, changedQuery, [
    "github",
  ]);
  assert.deepEqual(diff.receipt, {
    status: "unavailable",
    reason: "different-query",
    retriedSources: ["github"],
  });
  assert.match(renderNodes(diff.view.body), /because the query changed/);
  assert.match(diff.view.announcement, /because the query changed/);

  const nonComparable = buildSearchRecoveryRowReceipt(
    { state: "loading", text: "lint" },
    changedQuery,
    ["github"],
  );
  assert.deepEqual(nonComparable, {
    status: "unavailable",
    reason: "non-comparable-state",
    retriedSources: ["github"],
  });

  const noSources = buildSearchRecoveryRowReceipt(previous, previous, ["  "]);
  assert.deepEqual(noSources, {
    status: "unavailable",
    reason: "no-retried-sources",
    retriedSources: [],
  });
});

test("refuses ambiguous duplicate ids and escapes untrusted names as plain text", () => {
  const dup = {
    state: "results",
    text: "lint",
    rows: [
      makeRow({ id: "same-id", name: "First", sources: ["github"] }),
      makeRow({ id: "same-id", name: "Second", sources: ["github"] }),
    ],
    skipped: [],
  };
  const prev = {
    state: "results",
    text: "lint",
    rows: [],
    skipped: [{ source: "github", reason: "offline", message: "Offline." }],
  };
  assert.deepEqual(buildSearchRecoveryRowReceipt(prev, dup, ["github"]), {
    status: "unavailable",
    reason: "ambiguous-ids",
    retriedSources: ["github"],
  });

  const xss = {
    state: "results",
    text: "lint",
    rows: [
      makeRow({
        id: "xss-1",
        name: "<script>alert(1)</script>",
        sources: ["github"],
      }),
    ],
    skipped: [],
  };
  const { view } = searchViewWithRecoveryReceipt(prev, xss, ["github"]);
  const html = renderNodes(view.body);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
});
