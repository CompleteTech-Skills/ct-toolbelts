import assert from "node:assert/strict";
import test from "node:test";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  pendingQueueChangeSummaryView,
  summarizePendingQueueChanges,
} from "../packages/picker/src/pending-queue-change-summary.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  CANCEL_PENDING_REQUESTS_ACTION,
  OPEN_PENDING_REQUEST_ACTION,
  createReopenedPendingNavigation,
} from "../packages/picker/src/reopened-pending-navigation.ts";

function makeRequest(id, overrides = {}) {
  return {
    kind: "approval",
    itemId: "belt:release-check",
    itemName: "Release Check Belt",
    version: "1.2.0",
    operation: "download",
    reason: "Needs approval before continuing",
    id,
    askedAt: "2026-12-30T10:00:00.000Z",
    status: "waiting",
    answeredAt: null,
    ...overrides,
  };
}

function buildFixtures() {
  const beltDownload = makeRequest("req-belt-download", {
    operation: "download",
    reason: "Download release-check belt",
    askedAt: "2026-12-30T10:00:00.000Z",
  });
  const beltLoad = makeRequest("req-belt-load", {
    operation: "load",
    reason: "Load release-check belt",
    askedAt: "2026-12-30T10:01:00.000Z",
  });
  const unrelated = makeRequest("req-unrelated", {
    itemId: "skill:formatter",
    itemName: "Formatter Skill",
    version: "2.0.0",
    operation: "load",
    reason: "Load formatter skill",
    askedAt: "2026-12-30T10:02:00.000Z",
  });
  const refusedWaiting = makeRequest("req-refused", {
    itemId: "skill:audit",
    itemName: "Audit Skill",
    version: "0.9.0",
    operation: "download",
    reason: "Download audit skill",
    askedAt: "2026-12-30T09:59:00.000Z",
  });
  const refusedAnswered = {
    ...refusedWaiting,
    status: "refused",
    answeredAt: "2026-12-30T10:03:00.000Z",
  };
  // Same belt, name, version, operation and reason as beltDownload, but a new ID.
  const replacement = makeRequest("req-belt-download-reissued", {
    operation: "download",
    reason: "Download release-check belt",
    askedAt: "2026-12-30T10:04:00.000Z",
  });

  return {
    beltDownload,
    beltLoad,
    unrelated,
    refusedWaiting,
    refusedAnswered,
    replacement,
  };
}

function collectRequestIdsFromHtml(html) {
  return [...html.matchAll(/name="requestId" value="([^"]+)"/g)].map(
    (match) => match[1],
  );
}

function collectActionValuesFromHtml(html) {
  return [...html.matchAll(/name="action" value="([^"]+)"/g)].map(
    (match) => match[1],
  );
}

function findNodesByTag(nodes, tag, out = []) {
  for (const node of nodes) {
    if (typeof node === "string" || node === null || node === undefined) {
      continue;
    }
    if (node.tag === tag) out.push(node);
    if (Array.isArray(node.children)) {
      findNodesByTag(node.children, tag, out);
    }
  }
  return out;
}

function deepSnapshot(value) {
  return JSON.parse(JSON.stringify(value));
}

test("summary keeps a disappeared belt request distinct from a same-named replacement and an explicit refusal", () => {
  const {
    beltDownload,
    beltLoad,
    unrelated,
    refusedWaiting,
    refusedAnswered,
    replacement,
  } = buildFixtures();

  const previous = [beltDownload, beltLoad, unrelated, refusedWaiting];
  const current = [replacement, refusedAnswered, unrelated, beltLoad];
  const previousCopy = deepSnapshot(previous);
  const currentCopy = deepSnapshot(current);

  const summary = summarizePendingQueueChanges(previous, current);

  assert.deepEqual(
    summary.newlyWaiting.map((entry) => entry.id),
    [replacement.id],
  );
  assert.deepEqual(
    summary.stillWaiting.map((entry) => entry.id),
    [unrelated.id, beltLoad.id],
  );
  assert.deepEqual(
    summary.noLongerWaiting.map(({ request, outcome }) => [
      request.id,
      outcome,
    ]),
    [
      [beltDownload.id, "disappeared"],
      [refusedWaiting.id, "refused"],
    ],
  );

  // Neither source snapshot is mutated by summarizing.
  assert.deepEqual(previous, previousCopy);
  assert.deepEqual(current, currentCopy);

  const view = pendingQueueChangeSummaryView(summary);
  assert.deepEqual(accessibilityProblems(view), []);

  const html = renderNodes(view.body);
  assert.match(html, /not treated as approved/i);
  assert.match(html, /Newly waiting \(1\)/);
  assert.match(html, /Still waiting \(2\)/);
  assert.match(html, /No longer waiting \(2\)/);
  assert.match(html, /no longer present; outcome unknown/i);
  assert.match(html, /refusal recorded/i);
  assert.doesNotMatch(html, /approval recorded/i);

  // Only current waiting IDs have working review actions in the summary view.
  const actionRequestIds = collectRequestIdsFromHtml(html);
  assert.deepEqual(actionRequestIds, [
    replacement.id,
    unrelated.id,
    beltLoad.id,
  ]);
  assert.ok(!actionRequestIds.includes(beltDownload.id));
  assert.ok(!actionRequestIds.includes(refusedWaiting.id));

  // Only read-only open-pending-request actions are emitted.
  const actions = collectActionValuesFromHtml(html);
  assert.ok(actions.length > 0);
  for (const action of actions) {
    assert.equal(action, OPEN_PENDING_REQUEST_ACTION);
  }
});

test("reopened navigation gives working review actions only to current waiting IDs after disappearance", async () => {
  const {
    beltDownload,
    beltLoad,
    unrelated,
    refusedWaiting,
    refusedAnswered,
    replacement,
  } = buildFixtures();

  let listCalls = 0;
  let activeSnapshot = [beltDownload, beltLoad, unrelated, refusedWaiting];
  const reader = {
    async list() {
      listCalls += 1;
      return activeSnapshot;
    },
  };
  const nav = createReopenedPendingNavigation(reader);

  const firstOpen = await nav.open();
  assert.equal(firstOpen.status, "ready");
  assert.deepEqual(accessibilityProblems(firstOpen.view), []);
  assert.equal(listCalls, 1);
  assert.deepEqual(
    collectRequestIdsFromHtml(renderNodes(firstOpen.view.body)).sort(),
    [beltDownload.id, beltLoad.id, refusedWaiting.id, unrelated.id].sort(),
  );

  // Advance to the next snapshot: beltDownload disappears, refusedWaiting is explicitly refused,
  // and a replacement with the same name and operation arrives under a new ID.
  activeSnapshot = [replacement, refusedAnswered, unrelated, beltLoad];
  const activeCopy = deepSnapshot(activeSnapshot);

  // Disappeared request must not open or map to the replacement with a new ID.
  const disappearedSelection = await nav.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [beltDownload.id],
  });
  assert.equal(disappearedSelection.status, "refreshed");
  assert.equal(disappearedSelection.reason, "stale-or-missing");
  assert.deepEqual(accessibilityProblems(disappearedSelection.view), []);
  const disappearedHtml = renderNodes(disappearedSelection.view.body);
  assert.match(disappearedHtml, /no longer waiting/i);
  assert.doesNotMatch(disappearedHtml, /\bapproved\b|\bgranted\b|\bloaded\b/i);
  assert.deepEqual(
    collectRequestIdsFromHtml(disappearedHtml).sort(),
    [beltLoad.id, replacement.id, unrelated.id].sort(),
  );

  // Explicitly refused request must not have a working review action either.
  const refusedSelection = await nav.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [refusedWaiting.id],
  });
  assert.equal(refusedSelection.status, "refreshed");
  assert.equal(refusedSelection.reason, "stale-or-missing");
  assert.deepEqual(accessibilityProblems(refusedSelection.view), []);
  assert.ok(
    !collectRequestIdsFromHtml(
      renderNodes(refusedSelection.view.body),
    ).includes(refusedWaiting.id),
  );

  // Only current waiting IDs open, and each returns its own frozen details.
  for (const expected of [replacement, beltLoad, unrelated]) {
    const opened = await nav.select({
      action: [OPEN_PENDING_REQUEST_ACTION],
      requestId: [expected.id],
    });
    assert.equal(opened.status, "open");
    assert.equal(Object.isFrozen(opened.request), true);
    assert.deepEqual(opened.request, expected);
  }

  // Attempting permission-granting or load-triggering action names fails without side effects.
  for (const forbiddenAction of ["approve", "grant", "load", "answer-yes"]) {
    const refused = await nav.select({
      action: [forbiddenAction],
      requestId: [beltLoad.id],
    });
    assert.equal(refused.status, "refreshed");
    assert.equal(refused.reason, "invalid-selection");
  }

  assert.deepEqual(activeSnapshot, activeCopy);
});

test("reordering and reopening the queue keeps every surviving request bound to its own details", async () => {
  const { beltDownload, beltLoad, unrelated, refusedAnswered, replacement } =
    buildFixtures();

  const orders = [
    [replacement, refusedAnswered, unrelated, beltLoad],
    [beltLoad, unrelated, refusedAnswered, replacement],
    [unrelated, beltLoad, replacement, refusedAnswered],
  ];

  let activeSnapshot = orders[0];
  const nav = createReopenedPendingNavigation({
    async list() {
      return activeSnapshot;
    },
  });

  const expectedById = new Map([
    [beltLoad.id, beltLoad],
    [unrelated.id, unrelated],
    [replacement.id, replacement],
  ]);

  for (const ordered of orders) {
    activeSnapshot = ordered;
    const reopened = await nav.open("Reopened after reorder.");
    assert.equal(reopened.status, "ready");
    assert.deepEqual(accessibilityProblems(reopened.view), []);

    const html = renderNodes(reopened.view.body);
    const actions = collectActionValuesFromHtml(html);
    for (const action of actions) {
      assert.ok(
        action === OPEN_PENDING_REQUEST_ACTION ||
          action === CANCEL_PENDING_REQUESTS_ACTION,
        `unexpected action: ${action}`,
      );
    }

    const sections = findNodesByTag(reopened.view.body, "section");
    assert.equal(sections.length, 3);
    for (const section of sections) {
      const sectionHtml = renderNodes([section]);
      const ids = collectRequestIdsFromHtml(sectionHtml);
      assert.equal(ids.length, 1);
      const expected = expectedById.get(ids[0]);
      assert.ok(expected, `unexpected requestId in section: ${ids[0]}`);
      assert.ok(sectionHtml.includes(expected.itemName));
      assert.ok(sectionHtml.includes(expected.itemId));
      assert.ok(sectionHtml.includes(expected.version));
      assert.ok(sectionHtml.includes(expected.askedAt));
      assert.ok(sectionHtml.includes(expected.reason));
      assert.match(
        sectionHtml,
        expected.operation === "download" ? /Download/ : /Load/,
      );
    }

    for (const expected of expectedById.values()) {
      const selected = await nav.select({
        action: [OPEN_PENDING_REQUEST_ACTION],
        requestId: [expected.id],
      });
      assert.equal(selected.status, "open");
      assert.deepEqual(selected.request, expected);
    }

    const missingOriginal = await nav.select({
      action: [OPEN_PENDING_REQUEST_ACTION],
      requestId: [beltDownload.id],
    });
    assert.equal(missingOriginal.status, "refreshed");
    assert.equal(missingOriginal.reason, "stale-or-missing");
  }
});
