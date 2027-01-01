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

function checkRetryDecisions(firstId, retryId, firstLabel, retryLabel) {
  const input = {
    kind: "approval",
    itemId: "skill:alpha",
    itemName: "Alpha",
    version: "1",
    operation: "load",
    reason: "Load approval",
  };
  for (const reversed of [false, true]) {
    const ids = [firstId, retryId];
    const queue = createWaitingRequests({
      now: () => new Date("2026-12-30T10:00:00.000Z"),
      newId: () => ids.shift(),
    });
    const first = queue.add(input);
    queue.answer(first.id, reversed ? "yes" : "no", "person");
    const retry = queue.add(input);
    queue.answer(retry.id, reversed ? "no" : "yes", "person");

    const keys = (reversed ? [retry, first] : [first, retry]).map(
      ({ id, itemId, version, kind, operation }) =>
        key(id, itemId, version, kind, operation),
    );
    const progress = summarizeWaitingBeltProgress({
      beltName,
      revision,
      keys,
      requests: queue.list(),
    });
    assert.deepEqual(
      progress.items[0].steps.map((step) => step.requestId),
      reversed ? [retryId, firstId] : [firstId, retryId],
    );
    const html = renderNodes(waitingBeltProgressView(progress).body).normalize(
      "NFC",
    );
    const approved = reversed ? firstLabel : retryLabel;
    const refused = reversed ? retryLabel : firstLabel;
    assert.ok(
      html.includes(`<li>Load · Approval · Request ${refused} — refused</li>`),
    );
    assert.ok(
      html.includes(
        `<li>Load · Approval · Request ${approved} — approved</li>`,
      ),
    );
  }
}

test("a newline distinguishes retry decisions even when answers and key order are reversed", () => {
  checkRetryDecisions("r1", "r1\n", "r1", "r1\\u{a}");
});

test("canonically equivalent retry IDs remain distinct after NFC in both decision orders", () => {
  checkRetryDecisions("ré", "re\u0301", "ré", "re\\u{301}");
});

test("right-to-left letters cannot reorder retry IDs in either decision order", () => {
  checkRetryDecisions("r\u{5d0}1", "r1\u{5d0}", "r\\u{5d0}1", "r1\\u{5d0}");
});

test("a supplementary right-to-left letter triggers ASCII spelling for the whole ID", () => {
  checkRetryDecisions(
    "é\u{1e900}1",
    "é1\u{1e900}",
    "\\u{e9}\\u{1e900}1",
    "\\u{e9}1\\u{1e900}",
  );
});

test("request labels distinguish literal escapes, whitespace and invisible characters", () => {
  const ids = ["r1\n", "r1\\u{a}", " <&>\t\u00a0\u0085\u202e\u200b\ufeff "];
  const progress = summarizeWaitingBeltProgress({
    beltName,
    revision,
    keys: ids.map((id) => key(id, "skill:alpha", "1", "approval", "load")),
    requests: [],
  });
  assert.deepEqual(
    progress.items[0].steps.map((step) => step.requestId),
    ids,
  );
  const html = renderNodes(waitingBeltProgressView(progress).body);
  assert.ok(html.includes("Request r1\\u{a} — unanswered"));
  assert.ok(html.includes("Request r1\\\\u{a} — unanswered"));
  assert.ok(
    html.includes(
      "Request \\u{20}&lt;&amp;&gt;\\u{9}\\u{a0}\\u{85}\\u{202e}\\u{200b}\\u{feff}\\u{20} — unanswered",
    ),
  );
});

test("belt and item identities stay visible in headings and announcements", () => {
  const scope = { beltName: "release\n", revision: "rev\\u{a}" };
  const progress = summarizeWaitingBeltProgress({
    ...scope,
    keys: [key("r1", "skill:alpha\t", "1 ", "approval", "load", scope)],
    requests: [],
  });
  const view = waitingBeltProgressView(progress);
  const html = renderNodes(view.body);
  assert.ok(html.includes("<h2>Pending progress for release\\u{a}</h2>"));
  assert.ok(html.includes("<p>Revision rev\\\\u{a}.</p>"));
  assert.ok(html.includes("<h3>skill:alpha\\u{9} · 1\\u{20}</h3>"));
  assert.ok(view.announcement.includes("release\\u{a} revision rev\\\\u{a}."));
});

test("non-NFC headings and announcements escape each original non-ASCII code point", () => {
  const scope = { beltName: "A\u030a", revision: "rev-\u212b" };
  const progress = summarizeWaitingBeltProgress({
    ...scope,
    keys: [
      key("r1", "skill:\u1100\u1161", "é-e\u0301", "approval", "load", scope),
    ],
    requests: [],
  });
  const view = waitingBeltProgressView(progress);
  const html = renderNodes(view.body);
  assert.ok(html.includes("<h2>Pending progress for A\\u{30a}</h2>"));
  assert.ok(html.includes("<p>Revision rev-\\u{212b}.</p>"));
  assert.ok(
    html.includes("<h3>skill:\\u{1100}\\u{1161} · \\u{e9}-e\\u{301}</h3>"),
  );
  assert.ok(view.announcement.includes("A\\u{30a} revision rev-\\u{212b}."));
});

test("right-to-left identifiers keep their logical order in headings and announcements", () => {
  const scope = { beltName: "b\u{627}1", revision: "b1\u{627}" };
  const progress = summarizeWaitingBeltProgress({
    ...scope,
    keys: [key("r1", "skill:\u{5d0}1", "1\u{5d0}", "approval", "load", scope)],
    requests: [],
  });
  const view = waitingBeltProgressView(progress);
  const html = renderNodes(view.body);
  assert.ok(html.includes("<h2>Pending progress for b\\u{627}1</h2>"));
  assert.ok(html.includes("<p>Revision b1\\u{627}.</p>"));
  assert.ok(html.includes("<h3>skill:\\u{5d0}1 · 1\\u{5d0}</h3>"));
  assert.ok(view.announcement.includes("b\\u{627}1 revision b1\\u{627}."));
});
