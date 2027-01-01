import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  pendingQueueChangeSummaryView,
  summarizePendingQueueChanges,
} from "../packages/picker/src/pending-queue-change-summary.ts";

function request(id, overrides = {}) {
  return {
    kind: "approval",
    itemId: "skill:writer",
    itemName: "Writer Skill",
    version: "1.2.0",
    operation: "load",
    reason: "Needs a decision",
    id,
    askedAt: "2026-12-30T10:00:00.000Z",
    status: "waiting",
    answeredAt: null,
    ...overrides,
  };
}

function openableRequestIds(html) {
  return [...html.matchAll(/name="requestId" value="([^"]+)"/g)].map(
    ([, id]) => id,
  );
}

const identityVariations = [
  { field: "kind", override: { kind: "score" } },
  { field: "itemId", override: { itemId: "skill:other" } },
  { field: "operation", override: { operation: "download" } },
  { field: "version", override: { version: "2.0.0" } },
  { field: "askedAt", override: { askedAt: "2026-12-30T11:00:00.000Z" } },
];

for (const { field, override } of identityVariations) {
  test(`reused ID with changed ${field} treats old waiting question as disappeared and replacement as new`, () => {
    const oldRequest = request("reused-id");
    const replacement = request("reused-id", {
      ...override,
      itemName: "Replacement Skill",
    });

    const summary = summarizePendingQueueChanges([oldRequest], [replacement]);

    assert.deepEqual(summary.stillWaiting, []);
    assert.deepEqual(summary.newlyWaiting, [replacement]);
    assert.deepEqual(summary.noLongerWaiting, [
      { request: oldRequest, outcome: "disappeared" },
    ]);

    const html = renderNodes(pendingQueueChangeSummaryView(summary).body);
    assert.match(html, /Newly waiting \(1\)/);
    assert.match(html, /Still waiting \(0\)/);
    assert.match(html, /No longer waiting \(1\)/);
    assert.match(html, /Replacement Skill/);
    assert.match(html, /Writer Skill \(skill:writer\) · 1\.2\.0/);
    assert.match(html, /no longer present; outcome unknown/);
    assert.doesNotMatch(html, /approval recorded|refusal recorded/);
    assert.deepEqual(openableRequestIds(html), ["reused-id"]);
  });

  test(`reused ID with changed ${field} never acquires another question's recorded answer`, () => {
    for (const status of ["approved", "refused"]) {
      const oldRequest = request("reused-id");
      const answeredOther = request("reused-id", {
        ...override,
        itemName: "Other Item",
        status,
        answeredAt: "2026-12-30T12:00:00.000Z",
      });

      const summary = summarizePendingQueueChanges(
        [oldRequest],
        [answeredOther],
      );

      assert.deepEqual(summary.newlyWaiting, []);
      assert.deepEqual(summary.stillWaiting, []);
      assert.deepEqual(summary.noLongerWaiting, [
        { request: oldRequest, outcome: "disappeared" },
      ]);

      const html = renderNodes(pendingQueueChangeSummaryView(summary).body);
      assert.match(html, /Newly waiting \(0\)/);
      assert.match(html, /Still waiting \(0\)/);
      assert.match(html, /No longer waiting \(1\)/);
      assert.match(html, /Writer Skill \(skill:writer\) · 1\.2\.0/);
      assert.match(html, /no longer present; outcome unknown/);
      assert.doesNotMatch(html, /Other Item/);
      assert.doesNotMatch(html, /approval recorded|refusal recorded/);
      assert.deepEqual(openableRequestIds(html), []);
    }
  });
}

test("reordered snapshots preserve ordering, name-only updates, matching refusals, missing requests and same-timestamp arrivals", () => {
  const renamedStill = request("renamed-still", {
    itemId: "skill:alpha",
    itemName: "Alpha Old",
  });
  const matchedRefusal = request("matched-refusal", {
    itemId: "skill:beta",
    itemName: "Beta Old",
  });
  const missing = request("missing", {
    itemId: "skill:gamma",
    itemName: "Gamma Skill",
  });
  const replaced = request("replaced", {
    itemId: "skill:delta",
    itemName: "Delta Old",
  });
  const sameTimeNew = request("same-time-new", {
    itemId: "skill:epsilon",
    itemName: "Epsilon Skill",
    askedAt: "2026-12-30T10:00:00.000Z",
  });
  const mismatchedApproval = request("mismatched-approval", {
    itemId: "skill:zeta",
    itemName: "Zeta Original",
  });

  const previous = [
    matchedRefusal,
    missing,
    renamedStill,
    replaced,
    mismatchedApproval,
  ];
  const current = [
    request("replaced", {
      itemId: "skill:delta",
      itemName: "Delta New",
      version: "2.0.0",
    }),
    request("mismatched-approval", {
      itemId: "skill:zeta-other",
      itemName: "Zeta Other",
      status: "approved",
      answeredAt: "2026-12-30T10:05:00.000Z",
    }),
    request("renamed-still", {
      itemId: "skill:alpha",
      itemName: "Alpha Renamed",
    }),
    sameTimeNew,
    request("matched-refusal", {
      itemId: "skill:beta",
      itemName: "Beta Renamed",
      status: "refused",
      answeredAt: "2026-12-30T10:06:00.000Z",
    }),
  ];

  const previousCopy = structuredClone(previous);
  const currentCopy = structuredClone(current);

  const summary = summarizePendingQueueChanges(previous, current);

  // Inputs must not be mutated.
  assert.deepEqual(previous, previousCopy);
  assert.deepEqual(current, currentCopy);

  // Current snapshot order for newlyWaiting and stillWaiting.
  assert.deepEqual(
    summary.newlyWaiting.map((entry) => entry.id),
    ["replaced", "same-time-new"],
  );
  assert.deepEqual(
    summary.stillWaiting.map((entry) => [entry.id, entry.itemName]),
    [["renamed-still", "Alpha Renamed"]],
  );

  // Previous snapshot order for noLongerWaiting.
  assert.deepEqual(
    summary.noLongerWaiting.map(({ request: entry, outcome }) => [
      entry.id,
      entry.itemName,
      outcome,
    ]),
    [
      ["matched-refusal", "Beta Renamed", "refused"],
      ["missing", "Gamma Skill", "disappeared"],
      ["replaced", "Delta Old", "disappeared"],
      ["mismatched-approval", "Zeta Original", "disappeared"],
    ],
  );

  const html = renderNodes(pendingQueueChangeSummaryView(summary).body);
  assert.match(html, /Newly waiting \(2\)/);
  assert.match(html, /Still waiting \(1\)/);
  assert.match(html, /No longer waiting \(4\)/);
  assert.match(html, /Alpha Renamed \(skill:alpha\) · 1\.2\.0/);
  assert.match(
    html,
    /Beta Renamed \(skill:beta\) · 1\.2\.0 — refusal recorded/,
  );
  assert.match(
    html,
    /Gamma Skill \(skill:gamma\) · 1\.2\.0 — no longer present; outcome unknown/,
  );
  assert.match(
    html,
    /Delta Old \(skill:delta\) · 1\.2\.0 — no longer present; outcome unknown/,
  );
  assert.match(
    html,
    /Zeta Original \(skill:zeta\) · 1\.2\.0 — no longer present; outcome unknown/,
  );
  assert.doesNotMatch(html, /Zeta Other/);
  assert.doesNotMatch(html, /approval recorded/);

  // Only current waiting questions get an open button.
  assert.deepEqual(openableRequestIds(html), [
    "replaced",
    "same-time-new",
    "renamed-still",
  ]);
});

test("preserves duplicate-ID check within a single snapshot and rejects missing askedAt", () => {
  assert.throws(
    () =>
      summarizePendingQueueChanges(
        [request("dup"), request("dup", { itemId: "skill:different" })],
        [],
      ),
    /duplicate request IDs/,
  );
  assert.throws(
    () =>
      summarizePendingQueueChanges(
        [],
        [request("dup"), request("dup", { version: "9.9.9" })],
      ),
    /duplicate request IDs/,
  );
  assert.throws(
    () => summarizePendingQueueChanges([request("bad", { askedAt: "" })], []),
    /malformed request/,
  );
  assert.throws(
    () =>
      summarizePendingQueueChanges(
        [],
        [request("bad", { askedAt: undefined })],
      ),
    /malformed request/,
  );
});
