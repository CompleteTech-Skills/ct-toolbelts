import test from "node:test";
import assert from "node:assert/strict";
import { planWaitingLoadRetry } from "../packages/core/src/waiting-load-retry.ts";
import { createWaitingRequests } from "../packages/core/src/waiting-requests.ts";
import {
  buildWaitingReasonContinuity,
  captureWaitingReasonSnapshot,
  waitingReasonContinuityView,
} from "../packages/picker/src/waiting-reason-continuity.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

function makeRequest(overrides = {}) {
  return {
    id: "req-1",
    kind: "approval",
    itemId: "item-alpha",
    itemName: "Alpha Skill",
    version: "1.0.0",
    operation: "download",
    reason: "First approval needed",
    askedAt: "2026-12-01T10:00:00.000Z",
    status: "waiting",
    answeredAt: null,
    ...overrides,
  };
}

function makeQueue(options = {}) {
  let id = 0;
  return createWaitingRequests({
    now: () => new Date("2026-12-01T10:00:00.000Z"),
    newId: () => `req-${++id}`,
    ...options,
  });
}

function reopenQueue(queue) {
  return makeQueue({ saved: JSON.parse(JSON.stringify(queue.snapshot())) });
}

function assertNoNavigation(html) {
  assert.doesNotMatch(html, /<(?:form|input|button|a)\b|open-pending-request/i);
}

test("keeps scores and counts separate across whitespace in saved reasons", () => {
  const queue = makeQueue();
  const separators = [
    "\n",
    "\t",
    "\r",
    "\r\n",
    "\v",
    "\f",
    "\u0085",
    "\u2028",
    "\u2029",
  ];
  for (const [index, separator] of separators.entries()) {
    queue.add({
      kind: "score",
      operation: "load",
      itemId: "belt",
      itemName: "Daily\tBelt",
      version: String(index),
      reason: "Load score: 75" + separator + "2 tools",
    });
  }
  const continuity = buildWaitingReasonContinuity(reopenQueue(queue).list());
  const html = renderPage(waitingReasonContinuityView(continuity));
  assert.equal(
    html.match(/<dd>Load score: 75 2 tools<\/dd>/g)?.length,
    separators.length,
  );
  assert.match(html, /<h3>Daily Belt \(belt\) · Load<\/h3>/);
});

test("separates the item lines from a reopened load retry reason", () => {
  const waitingRequests = makeQueue();
  const { waitingRequest } = planWaitingLoadRetry({
    waitingRequests,
    belt: { id: "belt", name: "Daily Belt", version: "1.0.0" },
    context: { totalContext: 100_000, alreadyLoaded: [] },
    requested: [
      { id: "a", name: "Alpha", kind: "tool", tokens: 19_600 },
      { id: "b", name: "Beta", kind: "tool", tokens: 10_000 },
    ],
  });
  assert.match(
    waitingRequest.reason,
    /\n- Alpha \(19600 tokens\)\n- Beta \(10000 tokens\)/,
  );
  const continuity = buildWaitingReasonContinuity(
    reopenQueue(waitingRequests).list(),
  );
  const html = renderPage(waitingReasonContinuityView(continuity));
  assert.ok(
    html.includes(
      "<dd>" + waitingRequest.reason.replaceAll("\n", " ") + "</dd>",
    ),
  );
  assert.deepEqual(continuity.groups[0].entries[0].request, waitingRequest);
});

test("groups by exact itemId and operation in request order and preserves every unanswered entry", () => {
  const input = [
    makeRequest({
      id: "req-3",
      version: "1.2.0",
      reason: "Latest download request",
      askedAt: "2026-12-01T10:05:00.000Z",
    }),
    makeRequest({
      id: "req-1",
      version: "1.0.0",
      reason: "Initial download request",
      askedAt: "2026-12-01T10:00:00.000Z",
    }),
    makeRequest({
      id: "req-2",
      version: "1.1.0",
      reason: "Follow-up download request",
      askedAt: "2026-12-01T10:02:00.000Z",
    }),
    makeRequest({
      id: "req-done",
      version: "0.9.0",
      reason: "Already decided",
      askedAt: "2026-11-30T10:00:00.000Z",
      status: "approved",
      answeredAt: "2026-11-30T10:05:00.000Z",
    }),
  ];

  const continuity = buildWaitingReasonContinuity(input);
  assert.equal(continuity.groups.length, 1);
  assert.equal(continuity.totalWaiting, 3);
  assert.equal(continuity.totalEarlier, 2);

  const group = continuity.groups[0];
  assert.equal(group.itemId, "item-alpha");
  assert.equal(group.operation, "download");
  assert.deepEqual(
    group.entries.map((entry) => entry.request.id),
    ["req-1", "req-2", "req-3"],
  );
  assert.deepEqual(
    group.entries.map((entry) => entry.requestOrder),
    [1, 2, 3],
  );
  assert.deepEqual(group.mostRecentlyRequestedVersions, ["1.2.0"]);
  assert.equal(group.tiesLatestTimestamp, false);
  assert.equal(group.entries[0].predatesMostRecentlyRequested, true);
  assert.equal(group.entries[1].predatesMostRecentlyRequested, true);
  assert.equal(group.entries[2].isMostRecentlyRequested, true);
  assert.match(group.entries[2].label, /does not mean newest release/i);

  const html = renderPage(waitingReasonContinuityView(continuity));
  assert.match(html, /Initial download request/);
  assert.match(html, /Follow-up download request/);
  assert.match(html, /Latest download request/);
  assert.match(html, /does not mean newest release/i);
  assert.doesNotMatch(html, /Already decided/);
});

test("refusing a later download leaves the older unanswered request earlier", () => {
  let now = "2026-12-01T10:00:00.000Z";
  const queue = makeQueue({ now: () => new Date(now) });
  const first = queue.add(makeRequest());
  now = "2026-12-01T10:01:00.000Z";
  const second = queue.add(makeRequest({ version: "2.0.0" }));
  const previous = captureWaitingReasonSnapshot(queue);
  now = "2026-12-01T10:02:00.000Z";
  queue.answer(second.id, "no", "person");
  const current = captureWaitingReasonSnapshot(queue);
  const continuity = buildWaitingReasonContinuity(current, { previous });
  const [group] = continuity.groups;
  assert.equal(group.latestAskedAt, second.askedAt);
  assert.deepEqual(group.mostRecentlyRequestedVersions, ["2.0.0"]);
  assert.equal(group.tiesLatestTimestamp, false);
  assert.deepEqual(
    group.entries.map((entry) => entry.request),
    [first],
  );
  assert.equal(group.entries[0].predatesMostRecentlyRequested, true);
  assert.equal(group.entries[0].isMostRecentlyRequested, false);
  assert.deepEqual(group.countsByKind, { approval: 1, score: 0, flagged: 0 });
  assert.equal(group.earlierCount, 1);
  assert.equal(continuity.totalWaiting, 1);
  assert.equal(continuity.totalEarlier, 1);
  assert.equal(continuity.noLongerWaiting[0].outcome, "refused");

  const view = waitingReasonContinuityView(continuity);
  assert.match(view.announcement, /1 earlier,/);
  const html = renderPage(view);
  assert.ok(
    html.includes(
      "Most recently requested version: 2.0.0 at " + second.askedAt,
    ),
  );
  assert.match(html, /Version 1\.0\.0 · Earlier unanswered question/);
  assert.match(html, /version 2\.0\.0 .*now marked refused/);
  assert.deepEqual(queue.list(), current);
});

test("approving either simultaneous request keeps both versions tied for latest", () => {
  for (const index of [0, 1]) {
    const queue = makeQueue();
    const requests = ["1.0.0", "2.0.0"].map((version) =>
      queue.add(makeRequest({ version })),
    );
    queue.answer(requests[index].id, "yes", "person");
    const continuity = buildWaitingReasonContinuity(queue.list());
    const [group] = continuity.groups;
    assert.equal(group.tiesLatestTimestamp, true);
    assert.deepEqual(group.mostRecentlyRequestedVersions, ["1.0.0", "2.0.0"]);
    assert.equal(continuity.totalWaiting, 1);
    assert.equal(continuity.totalEarlier, 0);
    const [entry] = group.entries;
    assert.deepEqual(entry.request, requests[1 - index]);
    assert.equal(entry.isMostRecentlyRequested, true);
    assert.equal(entry.tiesLatestTimestamp, true);
    const html = renderPage(waitingReasonContinuityView(continuity));
    assert.ok(
      html.includes(
        `Tied for most recently requested time (${entry.request.askedAt}): 1.0.0, 2.0.0`,
      ),
    );
    assert.match(html, /· Tied for most recently requested time/);
    assert.ok(!html.includes(requests[index].id));
  }
});

test("answered requests can tie earlier and latest times without adding rows or groups", () => {
  const answered = makeRequest({
    id: "answered",
    itemName: "Previous name",
    kind: "flagged",
    status: "approved",
    answeredAt: "2026-12-01T10:05:00.000Z",
  });
  const latest = {
    ...answered,
    id: "latest",
    version: "2.0.0",
    askedAt: "2026-12-01T10:02:00.000Z",
  };
  const other = { ...answered, askedAt: "2026-12-01T10:03:00.000Z" };
  const waiting = makeRequest();
  const continuity = buildWaitingReasonContinuity([
    { ...other, id: "other-operation", operation: "load" },
    { ...other, id: "other-item", itemId: waiting.itemId + " " },
    latest,
    answered,
    waiting,
    { ...latest, id: "same-version", kind: "score" },
  ]);
  assert.equal(continuity.groups.length, 1);
  const [group] = continuity.groups;
  assert.equal(group.itemName, waiting.itemName);
  assert.equal(group.latestAskedAt, latest.askedAt);
  assert.equal(group.tiesLatestTimestamp, true);
  assert.deepEqual(group.mostRecentlyRequestedVersions, ["2.0.0"]);
  assert.deepEqual(group.countsByKind, { approval: 1, score: 0, flagged: 0 });
  assert.equal(group.earlierCount, 1);
  assert.equal(group.entries.length, 1);
  assert.equal(group.entries[0].tiesLatestTimestamp, false);
  assert.match(group.entries[0].label, /Earlier unanswered question .*tied/);
});

test("handles interleaved versions in request order without claiming newest release", () => {
  const input = [
    makeRequest({
      id: "r1",
      version: "1.0.0",
      kind: "approval",
      reason: "Ask v1 first",
      askedAt: "2026-12-01T09:00:00.000Z",
    }),
    makeRequest({
      id: "r2",
      version: "2.0.0",
      kind: "approval",
      reason: "Ask v2 second",
      askedAt: "2026-12-01T09:05:00.000Z",
    }),
    makeRequest({
      id: "r3",
      version: "1.0.0",
      kind: "score",
      reason: "Score check on v1 requested last",
      askedAt: "2026-12-01T09:10:00.000Z",
    }),
  ];

  const continuity = buildWaitingReasonContinuity(input);
  assert.equal(continuity.groups.length, 1);
  assert.equal(continuity.totalWaiting, 3);
  const group = continuity.groups[0];

  assert.deepEqual(
    group.entries.map((entry) => [entry.request.id, entry.request.version]),
    [
      ["r1", "1.0.0"],
      ["r2", "2.0.0"],
      ["r3", "1.0.0"],
    ],
  );
  assert.deepEqual(group.mostRecentlyRequestedVersions, ["1.0.0"]);
  assert.equal(group.entries[0].predatesMostRecentlyRequested, true);
  assert.equal(group.entries[1].predatesMostRecentlyRequested, true);
  assert.equal(group.entries[2].isMostRecentlyRequested, true);
  assert.equal(group.countsByKind.approval, 2);
  assert.equal(group.countsByKind.score, 1);

  const view = waitingReasonContinuityView(continuity);
  const html = renderPage(view);
  assert.match(html, /not claimed to be the newest release/i);
  assert.match(html, /Ask v1 first/);
  assert.match(html, /Ask v2 second/);
  assert.match(html, /Score check on v1 requested last/);
});

test("handles equal timestamps without picking one version as strictly newer", () => {
  const sameTime = "2026-12-01T12:00:00.000Z";
  const input = [
    makeRequest({
      id: "eq-b",
      version: "2.0.0",
      kind: "approval",
      reason: "Approval for v2 at same time",
      askedAt: sameTime,
    }),
    makeRequest({
      id: "eq-a",
      version: "1.0.0",
      kind: "approval",
      reason: "Approval for v1 at same time",
      askedAt: sameTime,
    }),
    makeRequest({
      id: "eq-c",
      version: "2.0.0",
      kind: "score",
      reason: "Score question for v2 at same time",
      askedAt: sameTime,
    }),
  ];

  const continuity = buildWaitingReasonContinuity(input);
  assert.equal(continuity.groups.length, 1);
  assert.equal(continuity.totalWaiting, 3);
  assert.equal(continuity.totalEarlier, 0);

  const group = continuity.groups[0];
  assert.equal(group.tiesLatestTimestamp, true);
  assert.deepEqual(group.mostRecentlyRequestedVersions, ["1.0.0", "2.0.0"]);
  assert.deepEqual(
    group.entries.map((entry) => entry.request.id),
    ["eq-a", "eq-b", "eq-c"],
  );
  for (const entry of group.entries) {
    assert.equal(entry.requestOrder, 1);
    assert.equal(entry.isMostRecentlyRequested, true);
    assert.equal(entry.tiesLatestTimestamp, true);
    assert.equal(entry.predatesMostRecentlyRequested, false);
    assert.match(entry.label, /Tied for most recently requested time/i);
  }
});

test("earlier simultaneous requests keep a shared position and tie label after a later request", () => {
  const later = makeRequest({
    id: "c",
    version: "3",
    askedAt: "2026-12-01T10:05:00.000Z",
  });
  for (const [firstId, secondId] of [
    ["a", "b"],
    ["b", "a"],
  ]) {
    const continuity = buildWaitingReasonContinuity([
      later,
      makeRequest({ id: firstId, version: "1" }),
      makeRequest({ id: secondId, version: "2" }),
    ]);
    const [group] = continuity.groups;
    assert.equal(continuity.totalEarlier, 2);
    assert.equal(group.earlierCount, 2);
    assert.equal(group.tiesLatestTimestamp, false);
    assert.deepEqual(group.mostRecentlyRequestedVersions, ["3"]);
    assert.deepEqual(
      group.entries.map((entry) => entry.requestOrder),
      [1, 1, 2],
    );
    for (const entry of group.entries.slice(0, 2)) {
      assert.equal(entry.predatesMostRecentlyRequested, true);
      assert.equal(entry.isMostRecentlyRequested, false);
      assert.equal(entry.tiesLatestTimestamp, false);
      assert.match(entry.label, /earlier.*tied/i);
    }
    assert.equal(group.entries[2].isMostRecentlyRequested, true);
    assert.doesNotMatch(group.entries[2].label, /tied/i);
    const html = renderPage(waitingReasonContinuityView(continuity));
    assert.match(
      html,
      /<li value="1"><p>Approval question · Version 1 · Earlier[^<]*tied/i,
    );
    assert.match(
      html,
      /<li value="1"><p>Approval question · Version 2 · Earlier[^<]*tied/i,
    );
    assert.match(
      html,
      /<li value="2"><p>Approval question · Version 3 · Most recently/i,
    );
  }
});

test("keeps an older version requested again for a different operation in a separate group", () => {
  const input = [
    makeRequest({
      id: "dl-v1",
      operation: "download",
      version: "1.0.0",
      reason: "Download v1",
      askedAt: "2026-12-01T08:00:00.000Z",
    }),
    makeRequest({
      id: "dl-v2",
      operation: "download",
      version: "2.0.0",
      reason: "Download v2",
      askedAt: "2026-12-01T08:10:00.000Z",
    }),
    makeRequest({
      id: "ld-v1",
      operation: "load",
      version: "1.0.0",
      reason: "Load older v1 later",
      askedAt: "2026-12-01T08:20:00.000Z",
    }),
  ];

  const continuity = buildWaitingReasonContinuity(input);
  assert.equal(continuity.groups.length, 2);
  assert.equal(continuity.totalWaiting, 3);
  assert.equal(continuity.totalEarlier, 1);

  const downloadGroup = continuity.groups.find(
    (group) => group.operation === "download",
  );
  const loadGroup = continuity.groups.find(
    (group) => group.operation === "load",
  );
  assert.ok(downloadGroup);
  assert.ok(loadGroup);

  assert.deepEqual(
    downloadGroup.entries.map((entry) => entry.request.id),
    ["dl-v1", "dl-v2"],
  );
  assert.deepEqual(downloadGroup.mostRecentlyRequestedVersions, ["2.0.0"]);
  assert.equal(downloadGroup.earlierCount, 1);

  assert.deepEqual(
    loadGroup.entries.map((entry) => entry.request.id),
    ["ld-v1"],
  );
  assert.deepEqual(loadGroup.mostRecentlyRequestedVersions, ["1.0.0"]);
  assert.equal(loadGroup.earlierCount, 0);
});

test("keeps score, approval, and flagged questions distinct even with identical item, operation, version, and time", () => {
  const askedAt = "2026-12-01T14:00:00.000Z";
  const input = [
    makeRequest({
      id: "k-approval",
      kind: "approval",
      reason: "Needs person approval",
      askedAt,
    }),
    makeRequest({
      id: "k-score",
      kind: "score",
      reason: "Low safety score",
      askedAt,
    }),
    makeRequest({
      id: "k-flagged",
      kind: "flagged",
      reason: "Flagged by rule",
      askedAt,
    }),
  ];

  const continuity = buildWaitingReasonContinuity(input);
  assert.equal(continuity.totalWaiting, 3);
  const group = continuity.groups[0];
  assert.deepEqual(group.countsByKind, { approval: 1, score: 1, flagged: 1 });
  assert.deepEqual(group.mostRecentlyRequestedVersions, ["1.0.0"]);
  assert.equal(group.tiesLatestTimestamp, true);
  for (const entry of group.entries) {
    assert.equal(entry.isMostRecentlyRequested, true);
    assert.equal(entry.tiesLatestTimestamp, true);
    assert.match(entry.label, /Tied for most recently requested time/i);
  }
  assert.deepEqual(
    group.entries.map((entry) => entry.request.kind),
    ["approval", "flagged", "score"],
  );

  const html = renderPage(waitingReasonContinuityView(continuity));
  assert.match(html, /Approval question/);
  assert.match(html, /Score question/);
  assert.match(html, /Flagged item question/);
  assert.match(html, /1 approval, 1 score, 1 flagged/);
  assertNoNavigation(html);
  assert.ok(
    html.includes(`Tied for most recently requested time (${askedAt}): 1.0.0`),
  );
});

for (const status of ["waiting", "approved", "refused"]) {
  test(`reports the original question as missing when its replacement is ${status}`, () => {
    const original = makeRequest();
    for (const difference of [
      { version: "2.0.0" },
      { kind: "score" },
      { itemId: "item-alpha " },
      { operation: "load" },
      { askedAt: "2026-12-01T10:00:00.001Z" },
      { id: "req-2" },
    ]) {
      const replacement = makeRequest({
        ...difference,
        status,
        answeredAt: status === "waiting" ? null : "2026-12-01T10:05:00.000Z",
      });
      const continuity = buildWaitingReasonContinuity([replacement], {
        previous: [original],
      });
      const { noLongerWaiting, disappearedAfterReopen } = continuity;
      assert.equal(
        disappearedAfterReopen.length,
        1,
        JSON.stringify(difference),
      );
      assert.deepEqual(noLongerWaiting, disappearedAfterReopen);
      const [change] = disappearedAfterReopen;
      assert.deepEqual(change.request, original);
      assert.equal(change.outcome, "disappeared");
      assert.match(change.message, /outcome unknown/i);
      if (status === "waiting") {
        assert.deepEqual(continuity.groups[0].entries[0].request, replacement);
      } else {
        assert.equal(continuity.totalWaiting, 0);
      }
    }
  });
}

for (const [field, value] of [
  ["itemId", "item-beta"],
  ["askedAt", "2026-12-01T10:00:00.001Z"],
]) {
  test(`history identifies the original question when only ${field} changes`, () => {
    const original = makeRequest();
    const replacement = makeRequest({ [field]: value });
    const continuity = buildWaitingReasonContinuity([replacement], {
      previous: [original],
    });
    const html = renderPage(waitingReasonContinuityView(continuity));
    assert.ok(html.includes(value));
    assert.ok(
      html.includes(
        `<li>Approval question for download of ${original.itemId} version ${original.version} (request ${original.id}, asked at ${original.askedAt}) is no longer present after reopen; outcome unknown`,
      ),
    );
  });
}

function checkItemLabels(first, second, firstLabel, secondLabel) {
  for (const [current, previous, heading, history] of [
    [first, second, firstLabel, secondLabel],
    [second, first, secondLabel, firstLabel],
  ]) {
    const continuity = buildWaitingReasonContinuity(
      [makeRequest({ itemId: current })],
      {
        previous: [makeRequest({ itemId: previous })],
      },
    );
    assert.equal(continuity.groups[0].itemId, current);
    assert.equal(continuity.disappearedAfterReopen[0].request.itemId, previous);
    const html = renderPage(waitingReasonContinuityView(continuity))
      .normalize("NFC")
      .replace(/[ \t\r\n\f]+/g, " ");
    assert.ok(
      html.includes("<h3>Alpha Skill (" + heading + ") · Download</h3>"),
      heading,
    );
    assert.ok(
      html.includes(
        "<li>Approval question for download of " + history + " version 1.0.0 ",
      ),
      history,
    );
  }
}

test("current and missing item IDs distinguish tabs and literal escapes in either snapshot order", () => {
  checkItemLabels("alpha", "al\tpha", "alpha", "al\\u{9}pha");
  checkItemLabels("al\tpha", "al\\u{9}pha", "al\\u{9}pha", "al\\\\u{9}pha");
});

test("current and missing item IDs stay distinct after whitespace collapse and normalization", () => {
  checkItemLabels("al pha", "al  pha", "al\\u{20}pha", "al\\u{20}\\u{20}pha");
  checkItemLabels("é", "e\u0301", "é", "e\\u{301}");
  checkItemLabels("alpha", "al\u202epha", "alpha", "al\\u{202e}pha");
});

test("version labels distinguish invisible differences in summaries, rows and history", () => {
  const current = makeRequest({ version: "1\u200b" });
  const previous = [makeRequest({ version: "1\n" })];
  const continuity = buildWaitingReasonContinuity([current], { previous });
  const html = renderPage(waitingReasonContinuityView(continuity));
  assert.ok(html.includes("Most recently requested version: 1\\u{200b} at "));
  assert.ok(html.includes("Version 1\\u{200b} · "));
  assert.ok(html.includes("version 1\\u{a} (request req-1,"));

  const tied = buildWaitingReasonContinuity([
    current,
    makeRequest({ id: "req-2", version: "1 " }),
  ]);
  const tiedHtml = renderPage(waitingReasonContinuityView(tied));
  assert.ok(tiedHtml.includes("): 1\\u{20}, 1\\u{200b} —"));
});

test("request ID labels preserve spacing differences without changing the stored IDs", () => {
  const continuity = buildWaitingReasonContinuity(
    [makeRequest({ id: "r  1" })],
    {
      previous: [makeRequest({ id: "r 1" })],
    },
  );
  const html = renderPage(waitingReasonContinuityView(continuity));
  assert.equal(continuity.groups[0].entries[0].request.id, "r  1");
  assert.equal(continuity.disappearedAfterReopen[0].request.id, "r 1");
  assert.ok(html.includes("<dd>r\\u{20}\\u{20}1</dd>"));
  assert.ok(html.includes("(request r\\u{20}1, asked at "));
});

test("a saved page cannot open a different version that reuses the request ID after reopen", () => {
  const queue = makeQueue();
  const input = {
    kind: "approval",
    itemId: "writer",
    itemName: "Writer",
    operation: "download",
    version: "1.0.0",
    reason: "Review the download",
  };
  const original = queue.add(input);
  const previous = queue.list();
  const before = renderPage(
    waitingReasonContinuityView(buildWaitingReasonContinuity(previous)),
  );

  assert.equal(queue.answer(original.id, "no", "person").status, "answered");
  const reopened = reopenQueue(queue);
  const replacement = reopened.add({ ...input, version: "2.0.0" });
  assert.equal(replacement.id, original.id);
  const continuity = buildWaitingReasonContinuity(reopened.list(), {
    previous,
  });
  const after = renderPage(waitingReasonContinuityView(continuity));

  assert.match(before, /Approval question · Version 1\.0\.0 ·/);
  assert.match(after, /Approval question · Version 2\.0\.0 ·/);
  assert.match(after, /writer version 1\.0\.0 .*outcome unknown/);
  for (const page of [before, after]) {
    assert.ok(page.includes("<dd>" + original.id + "</dd>"));
    assertNoNavigation(page);
  }
  assert.deepEqual(reopened.list(), [replacement]);
});

test("the UTF-8 page distinguishes every saved score question without offering navigation", () => {
  const cases = [
    ["r\ud800", "r\\u{d800}"],
    ["r\ufffd", "r\ufffd"],
    ["r\udc00", "r\\u{dc00}"],
    ["r\0", "r\\u{0}"],
    ["r\r", "r\\u{d}"],
    ["r\r\n", "r\\u{d}\\u{a}"],
    ["r\n", "r\\u{a}"],
    ["r+\u{1f600}\t", "r+\u{1f600}\\u{9}"],
  ];
  const ids = cases.map(([id]) => id);
  const queue = makeQueue({ newId: () => ids.shift() });
  const requests = cases.map((_, index) =>
    queue.add({
      kind: "score",
      operation: "load",
      itemId: "belt",
      itemName: "Daily Belt",
      version: `${index + 1}.0.0`,
      reason: "Check this load",
    }),
  );
  const reopened = reopenQueue(queue);
  const view = waitingReasonContinuityView(
    buildWaitingReasonContinuity(reopened.list()),
  );
  const html = Buffer.from(renderPage(view), "utf8").toString("utf8");
  assertNoNavigation(html);
  const rows = html.match(/<li\b.*?<\/li>/gs);
  assert.equal(rows.length, requests.length);
  for (const [index, request] of requests.entries()) {
    const [, label] = cases[index];
    const row = rows.find((text) =>
      text.includes("Version " + request.version + " ·"),
    );
    assert.ok(row.includes("<dd>" + label + "</dd>"));
    assert.ok(row.includes("<dd>Check this load</dd>"));
  }
  assert.deepEqual(reopened.list(), requests);
});

test("only two captures from the same queue can confirm an answer for any question kind", () => {
  const queue = makeQueue();
  const requests = ["approval", "score", "flagged"].map((kind) =>
    queue.add({
      kind,
      operation: "load",
      itemId: "writer",
      itemName: "Writer",
      version: "1.0.0",
      reason: "Review the load",
    }),
  );
  const previous = captureWaitingReasonSnapshot(queue);
  const stillWaiting = buildWaitingReasonContinuity(
    captureWaitingReasonSnapshot(queue),
    { previous },
  );
  assert.equal(stillWaiting.totalWaiting, 3);
  assert.deepEqual(stillWaiting.noLongerWaiting, []);
  assert.deepEqual(stillWaiting.unconfirmedMatches, []);

  for (const request of requests) {
    queue.answer(
      request.id,
      request.kind === "approval" ? "no" : "yes",
      "person",
    );
  }
  const current = captureWaitingReasonSnapshot(queue);
  const answered = buildWaitingReasonContinuity(current, { previous });
  assert.deepEqual(
    answered.noLongerWaiting.map((change) => change.outcome),
    ["refused", "approved", "approved"],
  );
  assert.deepEqual(answered.unconfirmedMatches, []);
  assert.deepEqual(answered.disappearedAfterReopen, []);
  const html = renderPage(waitingReasonContinuityView(answered));
  assert.match(
    html,
    /Approval question for load of writer[^<]*now marked refused/,
  );
  assert.match(
    html,
    /Score question for load of writer[^<]*now marked approved/,
  );
  assert.match(
    html,
    /Flagged item question for load of writer[^<]*now marked approved/,
  );

  for (const [before, after] of [
    [previous, queue.list()],
    [JSON.parse(JSON.stringify(previous)), current],
    [[...previous], [...current]],
  ]) {
    const unconfirmed = buildWaitingReasonContinuity(after, {
      previous: before,
    });
    assert.deepEqual(unconfirmed.noLongerWaiting, []);
    assert.deepEqual(
      unconfirmed.unconfirmedMatches,
      previous.map((request, index) => ({
        previous: request,
        current: current[index],
      })),
    );
    assert.ok(Object.isFrozen(unconfirmed.unconfirmedMatches));
    assert.ok(Object.isFrozen(unconfirmed.unconfirmedMatches[0]));
  }
  assert.deepEqual(queue.list(), current);
});

test("replacing a queue's list method after reopen loses confirmation", () => {
  const queue = makeQueue();
  const first = requestLoadScore(
    queue,
    "publish",
    3_000,
    "alpha/publish",
    10_000,
  );
  const reader = { list: queue.list };
  const previous = captureWaitingReasonSnapshot(reader);
  queue.answer(first.id, "no", "person");
  const reopened = reopenQueue(queue);
  const second = requestLoadScore(
    reopened,
    "publish",
    3_000,
    "beta/publish",
    10_000,
  );
  reopened.answer(second.id, "yes", "person");
  reader.list = reopened.list;
  const current = captureWaitingReasonSnapshot(reader);
  const continuity = buildWaitingReasonContinuity(current, { previous });
  assert.deepEqual(continuity.noLongerWaiting, []);
  assert.deepEqual(continuity.unconfirmedMatches, [
    { previous: first, current: current[0] },
  ]);
});

test("recognizes approval of the same question when only its display text changes", () => {
  const approved = makeRequest({
    itemName: "Renamed skill",
    reason: "Updated reason",
    status: "approved",
    answeredAt: "2026-12-01T10:05:00.000Z",
  });
  // A single synthetic queue updates the text it presents for the same ID.
  let list = [makeRequest()];
  const queue = { list: () => list };
  const previous = captureWaitingReasonSnapshot(queue);
  list = [approved];
  const continuity = buildWaitingReasonContinuity(
    captureWaitingReasonSnapshot(queue),
    {
      previous,
    },
  );
  assert.deepEqual(continuity.disappearedAfterReopen, []);
  assert.equal(continuity.noLongerWaiting.length, 1);
  assert.equal(continuity.noLongerWaiting[0].outcome, "approved");
  assert.deepEqual(continuity.noLongerWaiting[0].request, approved);
  const html = renderPage(waitingReasonContinuityView(continuity));
  assert.match(
    html,
    /item-alpha[^<]*2026-12-01T10:00:00\.000Z[^<]*now marked approved/,
  );
});

for (const status of ["waiting", "approved", "refused"]) {
  test(`a replacement finding marked ${status} cannot hide or answer the original finding`, () => {
    const queue = makeQueue();
    const finding = {
      kind: "flagged",
      operation: "load",
      itemId: "writer",
      itemName: "Writer",
      version: "1.0.0",
      reason: "Rule A in a.txt",
    };
    const original = queue.add(finding);
    const previous = queue.list();
    queue.answer(original.id, status === "refused" ? "yes" : "no", "person");
    const reopened = reopenQueue(queue);
    const replacement = reopened.add({ ...finding, reason: "Rule B in b.txt" });
    assert.deepEqual({ ...replacement, reason: original.reason }, original);
    if (status !== "waiting") {
      reopened.answer(
        replacement.id,
        status === "approved" ? "yes" : "no",
        "person",
      );
    }
    const current = reopened.list();
    assert.equal(current[0].status, status);
    const continuity = buildWaitingReasonContinuity(current, { previous });
    assert.equal(continuity.disappearedAfterReopen.length, 1);
    assert.deepEqual(
      continuity.noLongerWaiting,
      continuity.disappearedAfterReopen,
    );
    const [change] = continuity.disappearedAfterReopen;
    assert.deepEqual(change.request, original);
    assert.equal(change.outcome, "disappeared");
    assert.match(change.message, /outcome unknown.*Rule A in a\.txt/);
    const html = renderPage(waitingReasonContinuityView(continuity));
    assert.match(
      html,
      /Flagged item question for load of writer[^<]*outcome unknown[^<]*Rule A in a\.txt/,
    );
    assert.doesNotMatch(html, /now marked (approved|refused)/);
    if (status === "waiting") {
      assert.deepEqual(continuity.groups[0].entries[0].request, replacement);
      assert.ok(html.includes("<dd>Rule B in b.txt</dd>"));
    }
    assert.deepEqual(reopened.list(), current);
  });
}

for (const kind of ["score", "flagged"]) {
  test(`${kind} reasons stay distinct in the waiting row and history after browser whitespace collapse`, () => {
    const prefix = kind === "score" ? "Load score: 75" : "Rule A";
    const suffix = kind === "score" ? "2 tools" : "in a.txt";
    const request = (separator) =>
      makeRequest({
        kind,
        operation: "load",
        reason: prefix + separator + suffix,
      });
    const escaped = (separator) =>
      prefix.replaceAll(" ", "\\u{20}") +
      separator +
      suffix.replaceAll(" ", "\\u{20}");
    for (const [first, second] of [
      [
        ["\n", "\\u{a}"],
        [" ", "\\u{20}"],
      ],
      [
        [" ", "\\u{20}"],
        ["  ", "\\u{20}\\u{20}"],
      ],
      [
        ["\u202e", "\\u{202e}"],
        ["", ""],
      ],
      [
        ["\t", "\\u{9}"],
        ["\\u{9}", "\\\\u{9}"],
      ],
      [
        ["\ud800", "\\u{d800}"],
        ["\ufffd", "\ufffd"],
      ],
    ]) {
      for (const [[now, nowLabel], [then, thenLabel]] of [
        [first, second],
        [second, first],
      ]) {
        const current = request(now);
        const previous = request(then);
        const continuity = buildWaitingReasonContinuity([current], {
          previous: [previous],
        });
        assert.equal(continuity.disappearedAfterReopen.length, 1);
        const html = Buffer.from(
          renderPage(waitingReasonContinuityView(continuity)),
          "utf8",
        )
          .toString("utf8")
          .replace(/[ \t\r\n\f]+/g, " ");
        const row = html.match(/<li value="1">.*?<\/li>/)[0];
        const history = html.match(/<li>.*?<\/li>/)[0];
        assert.ok(row.includes(escaped(nowLabel)), row);
        assert.ok(history.includes(escaped(thenLabel)), history);
        assert.match(history, /outcome unknown/);
        assert.doesNotMatch(html, /\u202e/);
        if (now === "\n" || then === "\n") {
          const readable = prefix + " " + suffix;
          assert.ok(row.includes("<dd>" + readable + "</dd>"));
          assert.ok(history.includes("“" + readable + "”"));
        }
      }
    }
  });
}

function requestLoadScore(
  waitingRequests,
  name,
  tokens,
  id = name,
  totalContext = 100_000,
) {
  return planWaitingLoadRetry({
    waitingRequests,
    belt: { id: "daily", name: "Daily Belt", version: "1.0.0" },
    context: { totalContext, alreadyLoaded: [] },
    requested: [{ id, name, kind: "tool", tokens }],
  }).waitingRequest;
}

for (const status of ["waiting", "approved", "refused"]) {
  test(`the ${status} status of a same-name tool on another server cannot determine the earlier outcome`, () => {
    const queue = makeQueue();
    const original = requestLoadScore(
      queue,
      "publish",
      3_000,
      "alpha/publish",
      10_000,
    );
    const previous = captureWaitingReasonSnapshot(queue);
    queue.answer(original.id, status === "refused" ? "yes" : "no", "person");
    const reopened = reopenQueue(queue);
    const replacement = requestLoadScore(
      reopened,
      "publish",
      3_000,
      "beta/publish",
      10_000,
    );
    assert.match(original.reason, /Load score is 75\.5/);
    assert.deepEqual(replacement, original);
    if (status !== "waiting") {
      reopened.answer(
        replacement.id,
        status === "approved" ? "yes" : "no",
        "person",
      );
    }
    const current = captureWaitingReasonSnapshot(reopened);
    assert.equal(current[0].status, status);
    const continuity = buildWaitingReasonContinuity(current, { previous });
    assert.deepEqual(
      continuity,
      buildWaitingReasonContinuity(reopened.list(), {
        previous: [...previous],
      }),
    );
    assert.deepEqual(continuity.noLongerWaiting, []);
    assert.deepEqual(continuity.disappearedAfterReopen, []);
    assert.deepEqual(continuity.unconfirmedMatches, [
      { previous: original, current: current[0] },
    ]);
    assert.equal(continuity.totalWaiting, status === "waiting" ? 1 : 0);
    const html = renderPage(waitingReasonContinuityView(continuity));
    assert.match(html, /Score question for load of daily[^<]*outcome unknown/);
    assert.ok(html.includes("Current record: " + status));
    assert.doesNotMatch(html, /now marked (approved|refused)/);
    assertNoNavigation(html);
    assert.deepEqual(reopened.list(), current);
  });
}

for (const [status, name, tokens] of [
  ["approved", "Beta", 40_000],
  ["waiting", "Beta", 30_000],
  ["refused", "Alpha", 40_000],
]) {
  test(`a different ${status} load with the same ID and time leaves the earlier score outcome unknown`, () => {
    const queue = makeQueue();
    const original = requestLoadScore(queue, "Alpha", 30_000);
    const previous = captureWaitingReasonSnapshot(queue);
    assert.equal(queue.answer(original.id, "no", "person").status, "answered");
    const answered = buildWaitingReasonContinuity(
      captureWaitingReasonSnapshot(queue),
      { previous },
    );
    assert.equal(answered.noLongerWaiting[0].outcome, "refused");

    const reopened = reopenQueue(queue);
    const replacement = requestLoadScore(reopened, name, tokens);
    assert.notEqual(replacement.reason, original.reason);
    assert.deepEqual({ ...replacement, reason: original.reason }, original);
    if (status !== "waiting") {
      reopened.answer(
        replacement.id,
        status === "approved" ? "yes" : "no",
        "person",
      );
    }
    const current = reopened.list();
    assert.equal(current[0].status, status);
    const continuity = buildWaitingReasonContinuity(current, { previous });
    assert.equal(continuity.disappearedAfterReopen.length, 1);
    assert.deepEqual(
      continuity.noLongerWaiting,
      continuity.disappearedAfterReopen,
    );
    const [change] = continuity.disappearedAfterReopen;
    assert.equal(change.outcome, "disappeared");
    assert.deepEqual(change.request, original);
    if (status === "waiting") {
      assert.deepEqual(continuity.groups[0].entries[0].request, replacement);
    }
    const html = renderPage(waitingReasonContinuityView(continuity));
    assert.match(html, /Score question for load of daily[^<]*outcome unknown/);
    assert.match(html, /Load score is 75\.5.*Alpha \(30000 tokens\)/);
    assert.doesNotMatch(html, /now marked (approved|refused)/);
  });
}

test("announces disappearances only when a previous snapshot was compared", () => {
  const queue = makeQueue();
  const input = {
    kind: "approval",
    operation: "load",
    itemId: "writer",
    itemName: "Writer",
    version: "1.0.0",
    reason: "Review the load",
  };
  queue.add(input);
  const second = queue.add({ ...input, version: "2.0.0" });
  const previous = queue.list();
  queue.answer(second.id, "no", "person");
  const current = reopenQueue(queue).list();

  for (const [options, expected] of [
    [undefined, "0 earlier."],
    [{ previous: [] }, "0 earlier, 0 disappeared after reopen."],
    [
      { previous },
      "0 earlier, 1 disappeared after reopen, 1 with uncertain history.",
    ],
  ]) {
    const continuity = buildWaitingReasonContinuity(current, options);
    const html = renderPage(waitingReasonContinuityView(continuity));
    const announcement = html.match(
      /<div id="announcement"[^>]*>([^<]*)<\/div>/,
    )[1];
    assert.equal(
      announcement,
      `Waiting question continuity: 1 unanswered across 1 item and operation groups, ${expected}`,
    );
  }
});

test("reports an earlier question disappearing after reopen without treating it as approved or dismissed", () => {
  const previous = [
    makeRequest({
      id: "old-missing",
      version: "1.0.0",
      kind: "score",
      reason: "Score question before reopen",
      askedAt: "2026-12-01T07:00:00.000Z",
    }),
    makeRequest({
      id: "old-refused",
      version: "1.0.0",
      kind: "approval",
      reason: "Approval question before reopen",
      askedAt: "2026-12-01T07:05:00.000Z",
    }),
    makeRequest({
      id: "still-waiting",
      version: "2.0.0",
      kind: "approval",
      reason: "Still waiting after reopen",
      askedAt: "2026-12-01T07:10:00.000Z",
    }),
  ];

  const current = [
    makeRequest({
      id: "old-refused",
      version: "1.0.0",
      kind: "approval",
      reason: "Approval question before reopen",
      askedAt: "2026-12-01T07:05:00.000Z",
      status: "refused",
      answeredAt: "2026-12-01T07:12:00.000Z",
    }),
    makeRequest({
      id: "still-waiting",
      version: "2.0.0",
      kind: "approval",
      reason: "Still waiting after reopen",
      askedAt: "2026-12-01T07:10:00.000Z",
    }),
  ];

  const continuity = buildWaitingReasonContinuity(current, { previous });
  assert.equal(continuity.totalWaiting, 1);
  assert.equal(continuity.disappearedAfterReopen.length, 1);
  assert.equal(continuity.disappearedAfterReopen[0].request.id, "old-missing");
  assert.equal(continuity.disappearedAfterReopen[0].outcome, "disappeared");
  assert.match(
    continuity.disappearedAfterReopen[0].message,
    /outcome unknown.*not treated as approved or dismissed/i,
  );
  assert.equal(continuity.noLongerWaiting.length, 1);
  assert.deepEqual(continuity.unconfirmedMatches, [
    { previous: previous[1], current: current[0] },
    { previous: previous[2], current: current[1] },
  ]);

  const html = renderPage(waitingReasonContinuityView(continuity));
  assert.match(html, /no longer waiting after reopen/i);
  assert.match(html, /old-missing/);
  assert.match(html, /outcome unknown/i);
  assert.match(
    html,
    /item-alpha[^<]*2026-12-01T07:05:00\.000Z[^<]*outcome unknown/,
  );
  assert.match(html, /Current record: refused/);
  assert.doesNotMatch(html, /now marked refused/);
});

test("keeps exact itemId distinct, does not mutate inputs, and rejects malformed snapshots", () => {
  const reqA = makeRequest({
    id: "exact-1",
    itemId: "item-alpha",
    askedAt: "2026-12-01T10:00:00.000Z",
  });
  const reqB = makeRequest({
    id: "exact-2",
    itemId: "item-alpha ",
    askedAt: "2026-12-01T10:00:00.000Z",
  });
  const snapshot = [reqA, reqB];
  const continuity = buildWaitingReasonContinuity(snapshot);
  assert.equal(continuity.groups.length, 2);
  assert.equal(Object.isFrozen(continuity), true);
  assert.equal(Object.isFrozen(continuity.groups), true);
  assert.equal(Object.isFrozen(continuity.groups[0].entries), true);
  assert.equal(snapshot.length, 2);
  assert.equal(reqA.status, "waiting");

  assert.throws(
    () => buildWaitingReasonContinuity([reqA, { ...reqA }]),
    /duplicate request IDs/i,
  );
  assert.throws(() => buildWaitingReasonContinuity("bad"), /must be an array/i);
  assert.throws(
    () =>
      buildWaitingReasonContinuity([makeRequest({ askedAt: "not-a-date" })]),
    /malformed/i,
  );
});

test("sanitizes control and bidi characters in the read-only view", () => {
  const input = [
    makeRequest({
      id: "safe-1",
      itemName: "Alpha\u202e\u0007",
      reason: "Reason\u2066 with controls\nline",
    }),
  ];
  const continuity = buildWaitingReasonContinuity(input);
  const view = waitingReasonContinuityView(continuity);
  const html = renderPage(view);
  assert.doesNotMatch(html, /\u202e|\u2066|\u0007/);
  assert.match(html, /Reason with controls line/);
  assert.match(
    html,
    /No request is dismissed, approved, or loaded automatically/i,
  );
});
