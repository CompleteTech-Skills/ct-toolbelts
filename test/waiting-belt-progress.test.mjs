import assert from "node:assert/strict";
import test from "node:test";
import { createWaitingRequests } from "../packages/core/src/waiting-requests.ts";
import {
  summarizeWaitingBeltProgress,
  waitingBeltProgressView,
} from "../packages/picker/src/waiting-belt-progress.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const beltName = "release-tools";
const revision = "rev-1";

function key(requestId, itemId, version, kind, operation, overrides = {}) {
  return {
    beltName,
    revision,
    itemId,
    version,
    kind,
    operation,
    requestId,
    ...overrides,
  };
}

function request(id, itemId, version, kind, operation, status = "waiting") {
  return {
    id,
    itemId,
    itemName: itemId,
    version,
    kind,
    operation,
    reason: "Needs review",
    askedAt: "2026-12-30T10:00:00.000Z",
    status,
    answeredAt: status === "waiting" ? null : "2026-12-30T11:00:00.000Z",
  };
}

test("summarizes exact belt revision steps before and after queue serialization", () => {
  const queue = createWaitingRequests({
    now: () => new Date("2026-12-30T10:00:00.000Z"),
    newId: (() => {
      let id = 0;
      return () => `request-${++id}`;
    })(),
  });
  const download = queue.add({
    kind: "approval",
    itemId: "skill:alpha",
    itemName: "Alpha",
    version: "1",
    operation: "download",
    reason: "Download approval",
  });
  const load = queue.add({
    kind: "approval",
    itemId: "skill:alpha",
    itemName: "Alpha",
    version: "1",
    operation: "load",
    reason: "Load approval",
  });
  queue.answer(download.id, "no", "person");
  queue.add({
    kind: "score",
    itemId: "tool:beta",
    itemName: "Beta",
    version: "2",
    operation: "load",
    reason: "Score approval",
  });
  const keys = [
    key(download.id, "skill:alpha", "1", "approval", "download"),
    key(load.id, "skill:alpha", "1", "approval", "load"),
    key("request-3", "tool:beta", "2", "score", "load"),
  ];
  const before = summarizeWaitingBeltProgress({
    beltName,
    revision,
    keys,
    requests: queue.list(),
  });
  const restored = createWaitingRequests({
    now: () => new Date(),
    newId: () => "unused",
    saved: queue.snapshot(),
  });
  const after = summarizeWaitingBeltProgress({
    beltName,
    revision,
    keys,
    requests: restored.list(),
  });
  assert.deepEqual(
    before.items.map(({ itemId, outstanding, refused, unanswered }) => [
      itemId,
      outstanding,
      refused,
      unanswered,
    ]),
    [
      ["skill:alpha", 2, 1, 1],
      ["tool:beta", 1, 0, 1],
    ],
  );
  assert.equal(after.totals.refused, 0);
  assert.equal(after.totals.unanswered, 3);
  assert.equal(after.items[0].steps[0].status, "unanswered");
  assert.equal(before.totals.outstanding, 3);
  assert.equal(before.totals.refused, 1);
  assert.equal(before.totals.unanswered, 2);
  assert.equal(load.status, "waiting");
});

test("deduplicates repeated supplied keys and isolates same-name belt revisions", () => {
  const requests = [request("r1", "skill:alpha", "1", "approval", "load")];
  const keys = [
    key("r1", "skill:alpha", "1", "approval", "load"),
    key("r1", "skill:alpha", "1", "approval", "load"),
    key("r2", "skill:alpha", "1", "approval", "load", {
      revision: "rev-2",
    }),
    key("r3", "skill:alpha", "1", "approval", "load", {
      beltName: "other-belt",
    }),
  ];
  const result = summarizeWaitingBeltProgress({
    beltName,
    revision,
    keys,
    requests,
  });
  assert.equal(result.items.length, 1);
  assert.equal(result.totals.outstanding, 1);
  const otherRevision = summarizeWaitingBeltProgress({
    beltName,
    revision: "rev-2",
    keys,
    requests,
  });
  assert.equal(otherRevision.totals.unanswered, 1);
});

function renderLoadDecisions(secondKind, reversed) {
  const first = key("r1", "skill:alpha", "1", "approval", "load");
  const second = key("r2", "skill:alpha", "1", secondKind, "load");
  const progress = summarizeWaitingBeltProgress({
    beltName,
    revision,
    keys: reversed ? [second, first] : [first, second],
    requests: [
      request(
        "r1",
        "skill:alpha",
        "1",
        "approval",
        "load",
        reversed ? "refused" : "approved",
      ),
      request(
        "r2",
        "skill:alpha",
        "1",
        secondKind,
        "load",
        reversed ? "approved" : "refused",
      ),
    ],
  });
  return renderNodes(waitingBeltProgressView(progress).body);
}

test("load approval and score warning labels identify which question was refused", () => {
  const original = renderLoadDecisions("score", false);
  const reversed = renderLoadDecisions("score", true);
  assert.match(original, /<li>Load · Approval · Request r1 — approved<\/li>/);
  assert.match(
    original,
    /<li>Load · Score warning · Request r2 — refused<\/li>/,
  );
  assert.match(
    reversed,
    /<li>Load · Score warning · Request r2 — approved<\/li>/,
  );
  assert.match(reversed, /<li>Load · Approval · Request r1 — refused<\/li>/);
});

test("successive load approvals show the decision for each request ID", () => {
  const original = renderLoadDecisions("approval", false);
  const reversed = renderLoadDecisions("approval", true);
  assert.match(original, /<li>Load · Approval · Request r1 — approved<\/li>/);
  assert.match(original, /<li>Load · Approval · Request r2 — refused<\/li>/);
  assert.match(reversed, /<li>Load · Approval · Request r2 — approved<\/li>/);
  assert.match(reversed, /<li>Load · Approval · Request r1 — refused<\/li>/);
});

test("a missing flagged item retains its request ID and renders it as text", () => {
  const requestId = "review<3>&";
  const progress = summarizeWaitingBeltProgress({
    beltName,
    revision,
    keys: [key(requestId, "skill:alpha", "1", "flagged", "download")],
    requests: [],
  });
  assert.equal(progress.items[0].steps[0].requestId, requestId);
  assert.match(
    renderNodes(waitingBeltProgressView(progress).body),
    /<li>Download · Flagged item · Request review&lt;3&gt;&amp; — unanswered<\/li>/,
  );
});

test("rendering is read-only, elapsed time does not answer, and disappearing rows remain unanswered", () => {
  const row = request("pending", "skill:alpha", "1", "approval", "download");
  let reads = 0;
  const requests = {
    list: async () => {
      reads++;
      return [row];
    },
  };
  const result = summarizeWaitingBeltProgress({
    beltName,
    revision,
    keys: [key("pending", "skill:alpha", "1", "approval", "download")],
    requests: [row],
    referenceAt: "2036-12-30T10:00:00.000Z",
  });
  const rendered = renderNodes(waitingBeltProgressView(result).body);
  assert.match(
    rendered,
    /Download · Approval · Request pending — unanswered · waiting \d+ ms/,
  );
  assert.match(rendered, /elapsed time does not imply consent/i);
  assert.equal(reads, 0);
  assert.equal(row.status, "waiting");
  const disappeared = summarizeWaitingBeltProgress({
    beltName,
    revision,
    keys: [key("pending", "skill:alpha", "1", "approval", "download")],
    requests: [],
  });
  assert.equal(disappeared.totals.unanswered, 1);
  assert.equal(disappeared.totals.refused, 0);
});
