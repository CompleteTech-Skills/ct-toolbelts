import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { findRetained } from "../packages/picker/src/retained-items.ts";
import {
  openRetainedBadgeDetail,
  returnFromRetainedBadgeDetail,
} from "../packages/picker/src/retained-badge-detail-return.ts";

function makeRow(overrides = {}) {
  return {
    id: "res-skill-1",
    kind: "skill",
    name: "Lint helper",
    provider: "example",
    sources: ["skills.sh"],
    trust: "Trust not known",
    scores: [],
    ...overrides,
  };
}

function makeSessionItem(overrides = {}) {
  return {
    id: "usage-skill-1",
    kind: "skill",
    name: "Lint helper",
    tokens: 900,
    loaded: false,
    inContext: true,
    ...overrides,
  };
}

function makeSnapshot(overrides = {}) {
  const rows = overrides.rows ?? [
    makeRow({ id: "res-skill-1", kind: "skill", name: "Lint helper" }),
    makeRow({ id: "res-other-1", kind: "skill", name: "Format helper" }),
    makeRow({ id: "res-unmatched", kind: "skill", name: "Plain helper" }),
  ];
  const sessionItems = overrides.sessionItems ?? [
    makeSessionItem({
      id: "usage-skill-1",
      kind: "skill",
      name: "Lint helper",
      tokens: 900,
    }),
    makeSessionItem({
      id: "usage-other-1",
      kind: "skill",
      name: "Format helper",
      tokens: 450,
    }),
  ];
  const resultToUsageIds =
    overrides.resultToUsageIds ??
    new Map([
      ["res-skill-1", "usage-skill-1"],
      ["res-other-1", "usage-other-1"],
    ]);

  return {
    sessionId: overrides.sessionId ?? "session-1",
    searchState: overrides.searchState ?? {
      state: "results",
      text: "helper",
      rows,
      skipped: [],
      selectedIds: overrides.selectedIds ?? ["res-skill-1", "res-unmatched"],
    },
    sessionItems,
    resultToUsageIds,
    newSession: overrides.newSession ?? { supported: true },
  };
}

function countOccurrences(text, needle) {
  return text.split(needle).length - 1;
}

test("opens detail connecting retained badge to before-and-after explanation without starting a session", () => {
  const previousRetained = findRetained([
    makeSessionItem({
      id: "usage-other-1",
      kind: "skill",
      name: "Format helper",
      tokens: 450,
    }),
  ]);
  const snapshot = makeSnapshot();

  const opened = openRetainedBadgeDetail({
    snapshot,
    resultId: "res-skill-1",
    previousRetained,
  });

  assert.equal(opened.ok, true);
  assert.equal(opened.badge.resultId, "res-skill-1");
  assert.equal(opened.badge.usageId, "usage-skill-1");
  assert.deepEqual(opened.selectedIds, ["res-skill-1", "res-unmatched"]);

  const html = renderNodes(opened.view.body);
  assert.match(html, /id="retained-badge-detail"/);
  assert.match(html, /skill Lint helper \(usage-skill-1\)/);
  assert.match(html, /Unloaded, still in context/);
  assert.match(html, /about 900 tokens estimate/);
  assert.match(html, /Changes since the previous check/);
  assert.match(html, /Newly retained: skill Lint helper\./);
  assert.match(html, /Already retained: skill Format helper\./);
  assert.match(html, /value="return-to-results"/);
  assert.equal(countOccurrences(html, 'value="new-session"'), 1);
  assert.equal(countOccurrences(html, "Start a new session"), 1);

  assert.match(
    opened.view.announcement ?? "",
    /Inspecting skill Lint helper \(usage-skill-1\): unloaded, still in context/,
  );
  assert.match(opened.view.announcement ?? "", /900 tokens estimate/);
});

test("refuses non-results, belt rows, and unmatched rows without side effects", () => {
  const nonResults = makeSnapshot({
    searchState: { state: "loading", text: "helper" },
  });
  const frozenNonResults = structuredClone(nonResults);
  assert.deepEqual(
    openRetainedBadgeDetail({
      snapshot: nonResults,
      resultId: "res-skill-1",
    }),
    { ok: false, reason: "not-results" },
  );
  assert.deepEqual(nonResults, frozenNonResults);

  const withBelt = makeSnapshot({
    rows: [
      makeRow({ id: "res-belt", kind: "belt", name: "Lint helper" }),
      makeRow({ id: "res-unmatched", kind: "skill", name: "Lint helper" }),
    ],
    resultToUsageIds: new Map([["res-belt", "usage-skill-1"]]),
  });
  assert.deepEqual(
    openRetainedBadgeDetail({ snapshot: withBelt, resultId: "res-belt" }),
    { ok: false, reason: "badge-not-found" },
  );
  assert.deepEqual(
    openRetainedBadgeDetail({ snapshot: withBelt, resultId: "res-unmatched" }),
    { ok: false, reason: "badge-not-found" },
  );
});

test("returns to refreshed snapshot preserving selection and leaving unrelated badges intact", () => {
  const initial = makeSnapshot({
    selectedIds: ["res-skill-1", "res-unmatched"],
  });
  const opened = openRetainedBadgeDetail({
    snapshot: initial,
    resultId: "res-skill-1",
  });
  assert.equal(opened.ok, true);

  const refreshed = makeSnapshot({
    selectedIds: [],
    sessionItems: [
      makeSessionItem({
        id: "usage-skill-1",
        kind: "skill",
        name: "Lint helper",
        tokens: 950,
      }),
      makeSessionItem({
        id: "usage-other-1",
        kind: "skill",
        name: "Format helper",
        tokens: 450,
      }),
    ],
  });

  const returned = returnFromRetainedBadgeDetail(opened.state, refreshed);
  assert.equal(returned.status, "still-retained");
  assert.equal(returned.detailCleared, false);
  assert.equal(returned.sessionReplaced, false);
  assert.equal(returned.departureReason, null);
  assert.deepEqual(returned.selectedIds, ["res-skill-1", "res-unmatched"]);
  assert.deepEqual(
    returned.matchedBadges.map((b) => b.resultId),
    ["res-skill-1", "res-other-1"],
  );
  assert.ok(returned.detailSection !== null);

  const html = renderNodes(returned.view.body);
  assert.match(html, /id="result-retained-0"/);
  assert.match(html, /id="result-retained-1"/);
  assert.doesNotMatch(html, /id="result-retained-2"/);
  assert.match(html, /id="result-item-0"[^>]*checked/);
  assert.match(html, /id="result-item-2"[^>]*checked/);
  assert.equal(countOccurrences(html, 'value="new-session"'), 1);
  assert.match(
    returned.view.announcement ?? "",
    /skill Lint helper \(usage-skill-1\): still unloaded in context/,
  );
});

test("distinguishes a namesake of another kind and clears obsolete detail", () => {
  const initial = makeSnapshot({
    selectedIds: ["res-skill-1", "res-unmatched"],
  });
  const opened = openRetainedBadgeDetail({
    snapshot: initial,
    resultId: "res-skill-1",
  });
  assert.equal(opened.ok, true);

  const refreshed = makeSnapshot({
    rows: [
      makeRow({ id: "res-skill-1", kind: "tool", name: "Lint helper" }),
      makeRow({ id: "res-other-1", kind: "skill", name: "Format helper" }),
      makeRow({ id: "res-unmatched", kind: "skill", name: "Plain helper" }),
    ],
    sessionItems: [
      makeSessionItem({
        id: "usage-skill-1",
        kind: "tool",
        name: "Lint helper",
        tokens: 900,
      }),
      makeSessionItem({
        id: "usage-other-1",
        kind: "skill",
        name: "Format helper",
        tokens: 450,
      }),
    ],
    resultToUsageIds: new Map([
      ["res-skill-1", "usage-skill-1"],
      ["res-other-1", "usage-other-1"],
    ]),
    selectedIds: [],
  });

  const returned = returnFromRetainedBadgeDetail(opened.state, refreshed);
  assert.equal(returned.status, "cleared");
  assert.equal(returned.detailCleared, true);
  assert.equal(returned.detailSection, null);
  assert.equal(returned.departureReason, "unknown");
  // res-skill-1 changed kind from skill to tool, so only res-unmatched stays selected.
  assert.deepEqual(returned.selectedIds, ["res-unmatched"]);
  // Unrelated badge stays intact; namesake tool badge is matched on its own identity.
  assert.deepEqual(
    returned.matchedBadges.map((b) => [b.resultId, b.item.kind]),
    [
      ["res-skill-1", "tool"],
      ["res-other-1", "skill"],
    ],
  );
  assert.match(
    returned.view.announcement ?? "",
    /Detail cleared for skill Lint helper \(usage-skill-1\)/,
  );
});

test("handles partial clearance while keeping unrelated badges and new-session offer", () => {
  const initial = makeSnapshot({
    selectedIds: ["res-skill-1", "res-other-1"],
  });
  const opened = openRetainedBadgeDetail({
    snapshot: initial,
    resultId: "res-skill-1",
  });
  assert.equal(opened.ok, true);

  // Selected item is reloaded (cleared from retained); Format helper remains retained.
  const refreshedSelectedCleared = makeSnapshot({
    sessionItems: [
      makeSessionItem({
        id: "usage-skill-1",
        kind: "skill",
        name: "Lint helper",
        tokens: 900,
        loaded: true,
      }),
      makeSessionItem({
        id: "usage-other-1",
        kind: "skill",
        name: "Format helper",
        tokens: 450,
      }),
    ],
    selectedIds: [],
  });

  const returnedCleared = returnFromRetainedBadgeDetail(
    opened.state,
    refreshedSelectedCleared,
  );
  assert.equal(returnedCleared.status, "cleared");
  assert.equal(returnedCleared.detailCleared, true);
  assert.equal(returnedCleared.departureReason, "reloaded");
  assert.equal(returnedCleared.repeatDeparture, false);
  assert.deepEqual(
    returnedCleared.matchedBadges.map((b) => b.resultId),
    ["res-other-1"],
  );
  assert.deepEqual(returnedCleared.selectedIds, ["res-skill-1", "res-other-1"]);

  const clearedHtml = renderNodes(returnedCleared.view.body);
  assert.doesNotMatch(clearedHtml, /id="result-retained-0"/);
  assert.match(clearedHtml, /id="result-retained-1"/);
  assert.equal(countOccurrences(clearedHtml, 'value="new-session"'), 1);
  assert.match(
    returnedCleared.view.announcement ?? "",
    /Detail cleared for skill Lint helper \(usage-skill-1\): item was reloaded\./,
  );
});

test("tracks repeat departure across inspection cycles", () => {
  const initial = makeSnapshot();
  const firstOpen = openRetainedBadgeDetail({
    snapshot: initial,
    resultId: "res-skill-1",
  });
  assert.equal(firstOpen.ok, true);

  const firstCleared = returnFromRetainedBadgeDetail(
    firstOpen.state,
    makeSnapshot({
      sessionItems: [
        makeSessionItem({
          id: "usage-skill-1",
          kind: "skill",
          name: "Lint helper",
          tokens: 900,
          loaded: true,
        }),
        makeSessionItem({
          id: "usage-other-1",
          kind: "skill",
          name: "Format helper",
          tokens: 450,
        }),
      ],
    }),
  );
  assert.equal(firstCleared.repeatDeparture, false);
  assert.equal(firstCleared.departureHistory.length, 1);

  // Item becomes retained again and is inspected a second time with prior departure history.
  const secondOpen = openRetainedBadgeDetail({
    snapshot: initial,
    resultId: "res-skill-1",
    pastDepartures: firstCleared.departureHistory,
  });
  assert.equal(secondOpen.ok, true);
  assert.match(
    secondOpen.view.announcement ?? "",
    /Previously departed 1 time in this session\./,
  );
  assert.match(
    renderNodes(secondOpen.view.body),
    /Previously departed 1 time in this session before returning to retained status\./,
  );

  // Departs a second time (left context).
  const secondCleared = returnFromRetainedBadgeDetail(
    secondOpen.state,
    makeSnapshot({
      sessionItems: [
        makeSessionItem({
          id: "usage-skill-1",
          kind: "skill",
          name: "Lint helper",
          tokens: 900,
          loaded: false,
          inContext: false,
        }),
        makeSessionItem({
          id: "usage-other-1",
          kind: "skill",
          name: "Format helper",
          tokens: 450,
        }),
      ],
    }),
  );
  assert.equal(secondCleared.status, "cleared");
  assert.equal(secondCleared.departureReason, "left-context");
  assert.equal(secondCleared.repeatDeparture, true);
  assert.equal(secondCleared.departureHistory.length, 2);
  assert.match(
    secondCleared.view.announcement ?? "",
    /item left context \(repeat departure\)\./,
  );
});

test("clears obsolete detail when the session is replaced during inspection", () => {
  const initial = makeSnapshot({
    sessionId: "session-old",
    selectedIds: ["res-skill-1", "res-unmatched"],
  });
  const opened = openRetainedBadgeDetail({
    snapshot: initial,
    resultId: "res-skill-1",
  });
  assert.equal(opened.ok, true);

  const replaced = makeSnapshot({
    sessionId: "session-new",
    sessionItems: [
      makeSessionItem({
        id: "usage-other-1",
        kind: "skill",
        name: "Format helper",
        tokens: 450,
      }),
    ],
    selectedIds: [],
  });

  const returned = returnFromRetainedBadgeDetail(opened.state, replaced);
  assert.equal(returned.status, "session-replaced");
  assert.equal(returned.detailCleared, true);
  assert.equal(returned.sessionReplaced, true);
  assert.equal(returned.detailSection, null);
  assert.equal(returned.beforeAfter, null);
  assert.deepEqual(returned.selectedIds, ["res-skill-1", "res-unmatched"]);
  assert.deepEqual(
    returned.matchedBadges.map((b) => b.resultId),
    ["res-other-1"],
  );
  assert.match(
    returned.view.announcement ?? "",
    /Session changed during inspection of skill Lint helper \(usage-skill-1\); previous detail was cleared\./,
  );
});

test("omits new-session form when starting a new session is unsupported", () => {
  const snapshot = makeSnapshot({
    newSession: {
      supported: false,
      reason: "This host cannot start a new session directly.",
    },
  });
  const opened = openRetainedBadgeDetail({
    snapshot,
    resultId: "res-skill-1",
  });
  assert.equal(opened.ok, true);
  const html = renderNodes(opened.view.body);
  assert.doesNotMatch(html, /value="new-session"/);
  assert.match(html, /This host cannot start a new session directly\./);
  assert.match(html, /Start a new session in your agent\./);
});
