import assert from "node:assert/strict";
import test from "node:test";
import { createPendingReviewTerminalInbox } from "../packages/adapters/pi/src/pending-review-terminal-inbox.ts";

function request(id, overrides = {}) {
  return {
    id,
    kind: "approval",
    itemId: `skill:${id}`,
    itemName: "Writer Skill",
    version: "1.0.0",
    operation: "load",
    reason: "Needs a person's approval",
    askedAt: "2026-12-30T10:00:00.000Z",
    status: "waiting",
    answeredAt: null,
    ...overrides,
  };
}

function harness(snapshot) {
  const intents = [];
  return {
    inbox: createPendingReviewTerminalInbox(snapshot, (intent) => {
      intents.push(intent);
    }),
    intents,
  };
}

function openFocusedRow(inbox) {
  inbox.handleInput("\t"); // rows
  inbox.handleInput("\t"); // actions
  inbox.handleInput("\r"); // open
}

test("empty queue is explicit and Escape returns a close navigation intent", () => {
  const { inbox, intents } = harness([]);
  assert.ok(inbox.render(80).join("\n").includes("No pending requests"));
  inbox.handleInput("\x1b");
  assert.deepEqual(intents, [{ type: "close" }]);
});

test("two versions with the same label remain distinct and details show exact operation and version", () => {
  const first = request("first", { version: "1.0.0", operation: "download" });
  const second = request("second", { version: "2.0.0", operation: "load" });
  const { inbox, intents } = harness([first, second]);

  inbox.handleInput("\t"); // rows
  inbox.handleInput("\u001b[B"); // second request
  inbox.handleInput("\t"); // actions
  inbox.handleInput("\r");

  const detail = inbox.render(80).join("\n");
  assert.match(detail, /Operation: load/);
  assert.match(detail, /2\.0\.0/);
  assert.match(detail, /second/);
  assert.deepEqual(intents, [{ type: "open", requestId: "second" }]);
  assert.deepEqual(
    inbox.snapshot().map((entry) => entry.id),
    ["first", "second"],
  );
});

test("refresh keeps list focus by request identity when a new row arrives before it", () => {
  const { inbox } = harness([request("one"), request("two")]);
  inbox.handleInput("\t"); // rows
  inbox.handleInput("\u001b[B");
  inbox.refresh([request("new"), request("one"), request("two")]);
  const rendered = inbox.render(80).join("\n");
  assert.match(rendered, /> \[ \] Load: Writer Skill.*two/);
  assert.doesNotMatch(rendered, /> \[ \] Load: Writer Skill.*new/);
});

test("removed detail returns to the list and explains that the request is gone", () => {
  const { inbox } = harness([request("one")]);
  openFocusedRow(inbox);
  inbox.refresh([]);
  const rendered = inbox.render(80).join("\n");
  assert.match(rendered, /no longer waiting/i);
  assert.match(rendered, /No pending requests/);
});

test("Escape backs out of detail and then closes the inbox", () => {
  const { inbox, intents } = harness([request("one")]);
  openFocusedRow(inbox);
  inbox.handleInput("\x1b");
  assert.match(inbox.render(80).join("\n"), /Pending requests/);
  inbox.handleInput("\x1b");
  assert.deepEqual(intents, [
    { type: "open", requestId: "one" },
    { type: "back" },
    { type: "close" },
  ]);
});

test("Back restores the inspected request focus so it can be opened again", () => {
  const { inbox, intents } = harness([request("one"), request("two")]);
  openFocusedRow(inbox);
  inbox.handleInput("\r");
  assert.match(inbox.render(80).join("\n"), /> \[ \] Load: Writer Skill.*one/);

  inbox.handleInput("\r");
  assert.deepEqual(intents, [
    { type: "open", requestId: "one" },
    { type: "back" },
    { type: "open", requestId: "one" },
  ]);
});

test("returning after the inspected request disappears focuses the first remaining row", () => {
  const { inbox, intents } = harness([request("one"), request("two")]);
  openFocusedRow(inbox);
  inbox.refresh([request("two")]);
  assert.match(inbox.render(80).join("\n"), /> \[ \] Load: Writer Skill.*two/);

  inbox.handleInput("\r"); // open the first remaining row
  assert.deepEqual(intents.at(-1), { type: "open", requestId: "two" });
});
