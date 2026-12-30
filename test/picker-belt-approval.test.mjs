import test from "node:test";
import assert from "node:assert/strict";
import {
  beltApprovalView,
  readBeltApproval,
  sortForApproval,
} from "../packages/picker/src/belt-approval.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const item = (id, provider, outcome = "approval-required", extra = {}) => ({
  id,
  kind: "skill",
  name: id,
  version: "v1.2.3",
  provider,
  trust: "Community",
  flags: [],
  decision: {
    outcome,
    reason: `${outcome} reason`,
    requiresHumanApproval: false,
  },
  ...extra,
});

const request = (items) => ({ requestId: "request-1", belt: "My belt", items });
const valuesFor = (items, requestId = "request-1") => ({
  request: [requestId],
  item: items.map(({ id, version }) => JSON.stringify([id, version])),
});

test("sorts approval required, covered, and blocked decisions", () => {
  const result = sortForApproval([
    item("ask", "p", "approval-required"),
    item("allowed", "p", "allowed"),
    item("warning", "p", "soft-warning"),
    item("paused", "p", "paused"),
    item("unknown", "p", "unverified"),
    item("other", "p", "something-else"),
  ]);
  assert.deepEqual(
    result.ask.map(({ id }) => id),
    ["ask"],
  );
  assert.deepEqual(
    result.covered.map(({ id }) => id),
    ["allowed", "warning"],
  );
  assert.deepEqual(
    result.blocked.map(({ id }) => id),
    ["paused", "unknown", "other"],
  );
});

test("renders only ask items in one grouped form and shows all item details", () => {
  const current = request([
    item("z", null, "approval-required", {
      name: "Zed",
      flags: ["flag one", "flag two"],
    }),
    item("a", "Acme", "approval-required", {
      name: "Alpha",
      kind: "tool",
      trust: "Local",
    }),
    item("covered", "Acme", "allowed"),
    item("warn", "Acme", "soft-warning", {
      decision: {
        outcome: "soft-warning",
        reason: "Changed version",
        requiresHumanApproval: false,
      },
    }),
    item("paused", "Acme", "paused", {
      decision: {
        outcome: "paused",
        reason: "Scan failed",
        requiresHumanApproval: true,
      },
    }),
  ]);
  const html = renderNodes(
    beltApprovalView(current, [
      { tag: "select", attrs: { name: "duration" }, children: [] },
    ]).body,
  );
  assert.match(html, /<h2>Covered items: 2<\/h2>/);
  assert.match(html, /Changed version/);
  assert.match(html, /Scan failed/);
  assert.match(
    html,
    /<h3>Acme<\/h3>[\s\S]*Alpha[\s\S]*<h3>Provider not known<\/h3>[\s\S]*Zed/,
  );
  assert.match(html, /tool/);
  assert.match(html, /v1\.2\.3/);
  assert.match(html, /Local/);
  assert.match(html, /flag one[\s\S]*flag two/);
  assert.match(html, /No flags/);
  assert.equal(
    (html.match(/name="action" value="approve-belt"/g) ?? []).length,
    1,
  );
  assert.equal(
    (html.match(/name="action" value="refuse-belt"/g) ?? []).length,
    1,
  );
  assert.equal((html.match(/name="item"/g) ?? []).length, 2);
  assert.match(html, /Approve these 2 items/);
  assert.match(html, /Do not approve/);
  assert.match(html, /name="duration"/);
  assert.doesNotMatch(html, /safe/i);
  assert.doesNotMatch(html, /name="item" value="\[&quot;paused/);
});

test("uses code-unit ordering and puts unknown providers last", () => {
  const result = sortForApproval([
    item("unknown", null),
    item("lower", "a", "approval-required", { name: "a" }),
    item("upper", "A", "approval-required", { name: "A" }),
  ]);
  const html = renderNodes(beltApprovalView(request(result.ask), []).body);
  assert.ok(html.indexOf("<h3>A</h3>") < html.indexOf("<h3>a</h3>"));
  assert.ok(
    html.indexOf("<h3>Provider not known</h3>") > html.indexOf("<h3>a</h3>"),
  );
});

test("does not show an approve button when there is nothing to ask", () => {
  const view = beltApprovalView(request([item("done", "Acme", "allowed")]), []);
  const html = renderNodes(view.body);
  assert.doesNotMatch(html, /approve-belt/);
  assert.match(html, /Do not approve/);
});

test("accepts the exact current ask set and refuses another request id", () => {
  const current = request([
    item("new", "Acme"),
    item("old", "Acme", "allowed"),
  ]);
  assert.deepEqual(
    readBeltApproval(valuesFor([{ id: "new", version: "v1.2.3" }]), current),
    {
      ok: true,
      approved: [{ id: "new", version: "v1.2.3" }],
    },
  );
  assert.deepEqual(
    readBeltApproval(
      valuesFor([{ id: "new", version: "v1.2.3" }], "other"),
      current,
    ),
    {
      ok: false,
      message: "The list changed and must be read again.",
    },
  );
});

test("refuses missing, extra, duplicate, changed-version, and blocked items", () => {
  const current = request([item("one", "Acme"), item("two", "Acme")]);
  const changedVersion = [
    { id: "one", version: "v9" },
    { id: "two", version: "v1.2.3" },
  ];
  for (const posted of [
    [{ id: "one", version: "v1.2.3" }],
    [
      { id: "one", version: "v1.2.3" },
      { id: "two", version: "v1.2.3" },
      { id: "extra", version: "v1" },
    ],
    [
      { id: "one", version: "v1.2.3" },
      { id: "one", version: "v1.2.3" },
    ],
    changedVersion,
  ]) {
    assert.deepEqual(readBeltApproval(valuesFor(posted), current), {
      ok: false,
      message: "The list changed and must be read again.",
    });
  }
  const blocked = request([item("paused", "Acme", "paused")]);
  assert.deepEqual(
    readBeltApproval(valuesFor([{ id: "paused", version: "v1.2.3" }]), blocked),
    {
      ok: false,
      message: "The list changed and must be read again.",
    },
  );
});

test("escapes hostile item names, providers, and reasons", () => {
  const hostile = item(
    "x",
    "<img src=x onerror=alert(1)>",
    "approval-required",
    {
      name: "<script>alert('x')</script>",
    },
  );
  const warning = item("warning", "Acme", "soft-warning", {
    decision: {
      outcome: "soft-warning",
      reason: "<b>reason</b>",
      requiresHumanApproval: false,
    },
  });
  const html = renderNodes(
    beltApprovalView(request([hostile, warning]), []).body,
  );
  assert.match(html, /&lt;script&gt;alert\(&#39;x&#39;\)&lt;\/script&gt;/);
  assert.match(html, /&lt;b&gt;reason&lt;\/b&gt;/);
  assert.doesNotMatch(html, /<script>|<img|<b>reason/);
});
