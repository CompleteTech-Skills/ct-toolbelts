import assert from "node:assert/strict";
import test from "node:test";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";
import {
  readServerOfferChoices,
  SERVER_OFFER_REVIEW_ACTION,
  serverOfferDetailsView,
} from "../packages/picker/src/server-offer-details.ts";
import { serverOfferToolNameConflicts } from "../packages/picker/src/server-offer-tool-name-conflicts.ts";

const tool = (name, digit) =>
  digit === undefined
    ? { name }
    : { name, fingerprint: `sha256:${digit.repeat(64)}` };

function fixture() {
  const belt = [
    { server: "present", tools: [tool("present_only", "1")] },
    {
      server: "alpha",
      package: "npm:@example/alpha@1.2.3",
      tools: [tool("search", "a"), tool("read", "b"), tool("write", "c")],
    },
    { server: "blocked", tools: [tool("blocked_only", "2")] },
    {
      server: "beta",
      url: "https://beta.example.test",
      tools: [tool("search", "d")],
    },
  ];
  return { belt, plan: planServerOffers(belt, [{ server: "present" }]) };
}

test("pairs each current offer with its own definitions and keeps every exact local match", () => {
  const { belt, plan } = fixture();
  plan.offers[0].tools.reverse();
  belt.reverse();
  const inventory = [
    { server: "first", tools: [tool("search", "a"), tool("read")] },
    { server: "second", tools: [tool("search", "a")] },
    { server: "third", tools: [tool("search", "d")] },
    {
      server: "other",
      tools: [
        tool("Write", "c"),
        tool("write ", "c"),
        tool("write_more"),
        tool("present_only"),
        tool("blocked_only"),
      ],
    },
  ];
  const before = structuredClone({ plan, belt, inventory });
  const { conflicts, view } = serverOfferToolNameConflicts(
    plan,
    belt,
    inventory,
  );
  assert.deepEqual(
    conflicts.map(({ offerIndex, server, tool, localServer, comparison }) => [
      offerIndex,
      server,
      tool,
      localServer,
      comparison,
    ]),
    [
      [0, "alpha", "read", "first", "unavailable"],
      [0, "alpha", "search", "first", "agree"],
      [0, "alpha", "search", "second", "agree"],
      [0, "alpha", "search", "third", "differ"],
      [1, "beta", "search", "first", "differ"],
      [1, "beta", "search", "second", "differ"],
      [1, "beta", "search", "third", "agree"],
    ],
  );
  const html = renderNodes([view.body[0]]);
  assert.match(html, /alpha.*read.*first.*unavailable/i);
  assert.match(
    html,
    /alpha.*search.*first.*agree.*second.*agree.*third.*differ/i,
  );
  assert.match(
    html,
    /beta.*search.*first.*differ.*second.*differ.*third.*agree/i,
  );
  assert.match(html, /behavior/i);
  assert.doesNotMatch(
    html,
    /other|write|present_only|blocked_only|<(form|input|button|a)\b/i,
  );
  assert.deepEqual({ plan, belt, inventory }, before);
});

test("inventory refresh adds and removes matches without changing proposals or earlier results", () => {
  const { plan, belt } = fixture();
  const response = readServerOfferChoices(
    {
      action: [SERVER_OFFER_REVIEW_ACTION],
      "offer-0": ["refuse"],
      "offer-1": ["add"],
    },
    plan,
  );
  assert.equal(response.status, "proposed");
  assert.equal(response.proposedOnly, true);
  const options = {
    choices: response.choices,
    previewId: "review-2",
    notice: "Review again.",
  };
  const base = serverOfferDetailsView(plan, options);
  const inventory = [{ server: "old", tools: [tool("read", "b")] }];
  const review = () =>
    serverOfferToolNameConflicts(plan, belt, inventory, options);
  const first = review();
  inventory.splice(0, 1, { server: "new", tools: [tool("write", "b")] });
  const second = review();
  inventory.length = 0;
  const empty = review();
  assert.deepEqual(
    first.conflicts.map((row) => row.tool),
    ["read"],
  );
  assert.deepEqual(
    second.conflicts.map((row) => row.tool),
    ["write"],
  );
  assert.deepEqual(empty.conflicts, []);
  assert.match(renderPage(first.view), /old<\/code>/);
  assert.doesNotMatch(renderPage(second.view), /old<\/code>/);
  assert.match(renderPage(second.view), /new<\/code>/);
  assert.match(renderPage(empty.view), /inventory is empty/i);
  assert.doesNotMatch(renderPage(empty.view), /(?:new|old)<\/code>/);
  for (const { view } of [first, second, empty]) {
    assert.deepEqual(view.body.slice(1), base.body);
    assert.ok(view.announcement.includes(base.announcement));
    const html = renderPage(view);
    assert.match(html, /id="offer-0-refuse"[^>]* checked/);
    assert.match(html, /id="offer-1-add"[^>]* checked/);
  }
});

test("never borrows evidence from a different source, changed tool set or ambiguous belt entry", () => {
  const { plan, belt } = fixture();
  const alpha = belt[1];
  const inventory = [{ server: "local", tools: [tool("read", "b")] }];
  for (const reviewed of [
    [],
    [{ ...alpha, server: "elsewhere" }],
    [{ ...alpha, package: "npm:@example/alpha@1.2.4" }],
    [{ ...alpha, tools: [tool("read", "b")] }],
    [alpha, structuredClone(alpha)],
    [
      {
        ...alpha,
        tools: [tool("search", "a"), tool("read"), tool("write", "c")],
      },
    ],
  ]) {
    const result = serverOfferToolNameConflicts(plan, reviewed, inventory);
    assert.deepEqual(
      result.conflicts.map((row) => row.comparison),
      ["unavailable"],
    );
    assert.match(renderPage(result.view), /unavailable/i);
  }
});

test("compares raw names before display cleanup and treats malformed fingerprints as unavailable", () => {
  const { plan, belt } = fixture();
  const inventory = [
    { server: "case-only", tools: [tool("READ"), tool("re\u202ead")] },
    {
      server: "local\u202e<&>",
      tools: [{ name: "read", fingerprint: "invalid" }],
    },
  ];
  const { conflicts, view } = serverOfferToolNameConflicts(
    plan,
    belt,
    inventory,
  );
  assert.deepEqual(
    conflicts.map((row) => row.comparison),
    ["unavailable"],
  );
  const html = renderPage(view);
  assert.match(html, /local&lt;&amp;&gt;/);
  assert.doesNotMatch(html, /\u202e|case-only|invalid| checked/);
});

test("no exact matches or no offers leave the original review available", () => {
  const { plan, belt } = fixture();
  for (const current of [plan, planServerOffers([], [])]) {
    const { conflicts, view } = serverOfferToolNameConflicts(current, belt, [
      { server: "unrelated", tools: [tool("Search")] },
    ]);
    assert.deepEqual(conflicts, []);
    assert.match(renderPage(view), /no proposed tool names match/i);
    assert.deepEqual(view.body.slice(1), serverOfferDetailsView(current).body);
  }
});

test("distinguishes local entries with the same label and keeps duplicate definitions ambiguous", () => {
  const { plan, belt } = fixture();
  const { conflicts, view } = serverOfferToolNameConflicts(plan, belt, [
    { server: "mirror", tools: [tool("read", "b")] },
    { server: "mirror", tools: [tool("read", "b")] },
    { server: "mixed", tools: [tool("read", "b"), tool("read", "a")] },
  ]);
  assert.deepEqual(
    conflicts.map(({ localIndex, comparison }) => [localIndex, comparison]),
    [
      [0, "agree"],
      [1, "agree"],
      [2, "unavailable"],
    ],
  );
  const html = renderNodes([view.body[0]]);
  assert.match(html, /local server 1 <code>mirror<\/code>/);
  assert.match(html, /local server 2 <code>mirror<\/code>/);
});

test("a changed offer cannot reuse the old source's fingerprint or proposed choice", () => {
  const { plan, belt } = fixture();
  const { choices } = readServerOfferChoices(
    {
      action: [SERVER_OFFER_REVIEW_ACTION],
      "offer-1": ["add"],
    },
    plan,
  );
  const changed = structuredClone(plan);
  changed.offers[1].url = "https://beta.example.test/next";
  const { conflicts, view } = serverOfferToolNameConflicts(
    changed,
    belt,
    [{ server: "local", tools: [tool("search", "d")] }],
    { choices },
  );
  assert.deepEqual(
    conflicts.map(({ server, comparison }) => [server, comparison]),
    [
      ["alpha", "differ"],
      ["beta", "unavailable"],
    ],
  );
  assert.doesNotMatch(renderPage(view), / checked/);
});
