import assert from "node:assert/strict";
import test from "node:test";
import { createWaitingRequests } from "../packages/core/src/waiting-requests.ts";
import { planWaitingLoadRetry } from "../packages/core/src/waiting-load-retry.ts";
import {
  SHOW_FULL_REQUEST_ACTION,
  SHOW_SMALLER_LOAD_ACTION,
  RETURN_TO_PENDING_REQUEST_ACTION,
  createPiSmallerLoadReview,
} from "../packages/adapters/pi/src/pi-smaller-load-review.ts";

const context = { totalContext: 100_000, alreadyLoaded: [] };
const belt = { id: "belt:daily", name: "Daily Belt", version: "1.2.3" };
const requested = [
  { id: "large-a", name: "Search", kind: "tool", tokens: 29_800 },
  { id: "large-b", name: "Search", kind: "tool", tokens: 100 },
  { id: "small", name: "Notes", kind: "skill", tokens: 100 },
];

function queue() {
  let id = 0;
  return createWaitingRequests({
    now: () => new Date("2026-12-30T10:00:00.000Z"),
    newId: () => `pending-${++id}`,
  });
}

function pending(queueStore, currentBelt = belt) {
  return planWaitingLoadRetry({
    requested,
    context,
    belt: currentBelt,
    waitingRequests: queueStore,
  }).waitingRequest;
}

function toActions(screen) {
  screen.handleInput("\t");
  screen.handleInput("\t");
}

test("shows full and smaller plans and returns without answering the pending request", () => {
  const waitingRequests = queue();
  const request = pending(waitingRequests);
  const before = waitingRequests.snapshot();
  const intents = [];
  const screen = createPiSmallerLoadReview(
    {
      requested,
      context,
      belt,
      waitingRequests,
      pendingRequestId: request.id,
      chosenIds: ["small"],
    },
    (intent) => intents.push(intent),
  );

  let lines = screen.render(120);
  assert.ok(lines.some((line) => line.includes("Full request")));
  assert.ok(lines.some((line) => line.includes("score")));
  assert.ok(lines.some((line) => line.includes("limit 75")));
  assert.ok(lines.some((line) => line.includes("29,800 tokens")));
  assert.ok(lines.some((line) => line.includes("Search [large-a]")));
  assert.ok(lines.some((line) => line.includes("Search [large-b]")));

  toActions(screen);
  screen.handleInput("\x1b[B");
  screen.handleInput("\r");
  lines = screen.render(120);
  assert.ok(lines.some((line) => line.includes("Smaller load")));
  assert.ok(lines.some((line) => line.includes("Left out")));
  assert.ok(lines.some((line) => line.includes("limit 75")));
  assert.ok(lines.some((line) => line.includes("full load scored")));

  screen.handleInput("\x1b[B");
  screen.handleInput("\x1b[B");
  screen.handleInput("\r");
  assert.deepEqual(intents, [
    { type: "return-to-pending-request", requestId: request.id },
  ]);
  assert.deepEqual(waitingRequests.snapshot(), before);
});

test("a retry at 75 still waits and its returned review remains read only", () => {
  const waitingRequests = queue();
  const request = pending(waitingRequests);
  const before = waitingRequests.snapshot();
  const screen = createPiSmallerLoadReview(
    {
      requested,
      context,
      belt,
      waitingRequests,
      pendingRequestId: request.id,
      chosenIds: ["large-a"],
    },
    () => {},
  );
  toActions(screen);
  screen.handleInput("\x1b[B");
  screen.handleInput("\r");
  assert.ok(screen.render(120).some((line) => line.includes("75 (limit 75)")));
  assert.ok(screen.render(120).some((line) => line.includes("still waiting")));
  const rows = screen.view().rows;
  assert.ok(rows.some((row) => row.id === "omitted:large-b"));
  assert.ok(rows.some((row) => row.id === "omitted:small"));
  assert.ok(
    rows
      .filter((row) => row.id.startsWith("omitted:"))
      .every((row) => row.detail.includes("still scores 75 (limit 75)")),
  );
  assert.deepEqual(waitingRequests.snapshot(), before);
});

test("Escape emits a close intent from the smaller-load review", () => {
  const waitingRequests = queue();
  const request = pending(waitingRequests);
  const intents = [];
  const screen = createPiSmallerLoadReview(
    {
      requested,
      context,
      belt,
      waitingRequests,
      pendingRequestId: request.id,
      chosenIds: ["small"],
    },
    (intent) => intents.push(intent),
  );

  screen.handleInput("\x1b");
  assert.deepEqual(intents, [{ type: "close" }]);
});

test("same display names remain distinct by item identity", () => {
  const waitingRequests = queue();
  const request = pending(waitingRequests);
  const screen = createPiSmallerLoadReview(
    {
      requested,
      context,
      belt,
      waitingRequests,
      pendingRequestId: request.id,
      chosenIds: ["small"],
    },
    () => {},
  );
  const lines = screen.render(120);
  assert.ok(lines.some((line) => line.includes("Search [large-a]")));
  assert.ok(lines.some((line) => line.includes("Search [large-b]")));
  assert.notEqual(
    screen.view().rows.find((row) => row.id === "item:large-a"),
    screen.view().rows.find((row) => row.id === "item:large-b"),
  );
});

test("a superseded belt version cannot be reviewed or returned as current", () => {
  const waitingRequests = queue();
  const request = pending(waitingRequests);
  const before = waitingRequests.snapshot();
  assert.throws(
    () =>
      createPiSmallerLoadReview(
        {
          requested,
          context,
          belt: { ...belt, version: "1.2.4" },
          waitingRequests,
          pendingRequestId: request.id,
          chosenIds: ["small"],
        },
        () => {},
      ),
    /does not match this belt version/,
  );
  assert.deepEqual(waitingRequests.snapshot(), before);
});

test("list navigation actions only change the visible list", () => {
  const waitingRequests = queue();
  const request = pending(waitingRequests);
  const before = waitingRequests.snapshot();
  const screen = createPiSmallerLoadReview(
    {
      requested,
      context,
      belt,
      waitingRequests,
      pendingRequestId: request.id,
      chosenIds: ["small"],
    },
    () => assert.fail("navigation must not emit a return intent"),
  );
  toActions(screen);
  screen.handleInput("\x1b[B");
  screen.handleInput("\r");
  assert.ok(screen.render(120).some((line) => line.includes("Smaller load")));
  screen.handleInput("\x1b[A");
  screen.handleInput("\r");
  assert.ok(screen.render(120).some((line) => line.includes("Full request")));
  assert.deepEqual(waitingRequests.snapshot(), before);
  assert.deepEqual(
    screen.actions().map((action) => action.id),
    [
      SHOW_FULL_REQUEST_ACTION,
      SHOW_SMALLER_LOAD_ACTION,
      RETURN_TO_PENDING_REQUEST_ACTION,
    ],
  );
});
