import assert from "node:assert/strict";
import test from "node:test";
import {
  createProviderBeltReview,
  providerBeltReviewView,
} from "../packages/adapters/pi/src/provider-belt-review.ts";

const item = (id, provider, decision, overrides = {}) => ({
  id,
  kind: "tool",
  name: "search",
  version: "1.2.3",
  provider,
  trust: "known",
  flags: [],
  decision: { outcome: decision, reason: `${decision} reason` },
  ...overrides,
});

const request = (items, requestId = "request-1") => ({
  requestId,
  belt: "research",
  items,
});

function focusActions(screen) {
  screen.handleInput("\x1b[Z");
}

function chooseAction(screen, index) {
  focusActions(screen);
  for (let i = 0; i < 3; i += 1) screen.handleInput("\x1b[A");
  for (let i = 0; i < index; i += 1) screen.handleInput("\x1b[B");
  screen.handleInput("\r");
}

test("shows approval questions grouped by provider with details and unique identities", () => {
  const input = request([
    item("same-a", "alpha", "approval-required", {
      version: "2.0",
      flags: ["review"],
    }),
    item("same-b", "beta", "approval-required", {
      version: "3.0",
      flags: ["changed"],
    }),
    item("unknown", null, "approval-required", { name: "new", version: "0.4" }),
  ]);
  const view = providerBeltReviewView(input);
  assert.equal(view.title, "Review belt: research");
  assert.deepEqual(
    view.rows.map((row) => row.id),
    [
      'provider:"alpha"',
      "item:same-a",
      'provider:"beta"',
      "item:same-b",
      "provider:null",
      "item:unknown",
    ],
  );
  assert.equal(
    view.rows[1].detail,
    "tool | version 2.0 | trust known | flags review",
  );
  assert.equal(
    view.rows[3].detail,
    "tool | version 3.0 | trust known | flags changed",
  );
  assert.equal(
    view.rows[5].detail,
    "tool | version 0.4 | trust known | flags none",
  );
});

test("covered and blocked pages are inspectable and never appear among questions", () => {
  const input = request([
    item("ask", "provider", "approval-required"),
    item("covered", "provider", "allowed"),
    item("blocked", "provider", "paused"),
  ]);
  const screen = createProviderBeltReview(input, () => {});
  chooseAction(screen, 1);
  assert.deepEqual(
    screen.view().rows.map((row) => row.id),
    ['provider:"provider"', "item:covered"],
  );
  screen.handleInput("\x1b[B");
  screen.handleInput("\r");
  assert.deepEqual(
    screen.view().rows.map((row) => row.id),
    ['provider:"provider"', "item:blocked"],
  );
  screen.handleInput("\x1b[A");
  screen.handleInput("\x1b[A");
  screen.handleInput("\r");
  assert.deepEqual(
    screen.view().rows.map((row) => row.id),
    ['provider:"provider"', "item:ask"],
  );
});

test("refresh moves a newly covered item out of questions and preserves server identities", () => {
  const first = request([
    item("server-a:search", "server-a", "approval-required"),
    item("server-b:search", "server-b", "approval-required"),
  ]);
  const screen = createProviderBeltReview(first, () => {});
  screen.refresh(
    request(
      [
        item("server-a:search", "server-a", "allowed"),
        item("server-b:search", "server-b", "approval-required"),
      ],
      "request-2",
    ),
  );
  assert.deepEqual(
    screen.view().rows.map((row) => row.id),
    ['provider:"server-b"', "item:server-b:search"],
  );
  chooseAction(screen, 1);
  assert.deepEqual(
    screen.view().rows.map((row) => row.id),
    ['provider:"server-a"', "item:server-a:search"],
  );
});

test("closing emits close only and produces no answer", () => {
  const emitted = [];
  const screen = createProviderBeltReview(
    request([item("ask", "provider", "approval-required")]),
    (intent) => emitted.push(intent),
  );
  screen.handleInput("\x1b");
  assert.deepEqual(emitted, [{ type: "close" }]);
  assert.equal("answer" in emitted[0], false);
});
