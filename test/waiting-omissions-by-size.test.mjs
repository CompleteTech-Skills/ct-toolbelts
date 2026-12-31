import assert from "node:assert/strict";
import test from "node:test";
import { planUnattendedLoad } from "../packages/core/src/smaller-load.ts";
import { createWaitingRequests } from "../packages/core/src/waiting-requests.ts";
import { waitingOmissionsBySize } from "../packages/picker/src/waiting-omissions-by-size.ts";

const requested = [
  { id: "keep", name: "Shared", kind: "skill", tokens: 5_000 },
  { id: "drop-b", name: "Shared", kind: "tool", tokens: 12_200 },
  { id: "drop-a", name: "Shared", kind: "tool", tokens: 12_200 },
];
const context = { totalContext: 100_000, alreadyLoaded: [] };
const originalPlan = planUnattendedLoad(requested, context);
const smallerPlan = planUnattendedLoad(requested, context, ["keep"]);

function waitingFixture() {
  const store = createWaitingRequests({
    now: () => new Date("2026-12-30T00:00:00.000Z"),
    newId: () => "request-1",
  });
  const request = store.add({
    kind: "score",
    itemId: "belt-1",
    itemName: "Belt",
    version: "revision-a",
    operation: "load",
    reason: "score 75",
  });
  return { store, request };
}

test("shows tied omissions by size with identity, score, limit, and waiting reason", () => {
  const { store, request } = waitingFixture();
  assert.equal(originalPlan.status, "waiting");
  assert.equal(smallerPlan.status, "go-ahead");

  const summary = waitingOmissionsBySize({
    request,
    currentSnapshot: store.snapshot(),
    originalPlan,
    requested,
    smallerPlan,
  });
  assert.match(summary, /original score 75, limit 75/);
  assert.match(summary, /smaller load went ahead/);
  assert.match(summary, /request is still waiting/);
  assert.ok(summary.indexOf("drop-a") < summary.indexOf("drop-b"));
  assert.match(summary, /Shared \[drop-a\] — 12200 tokens/);
  assert.match(summary, /Estimated omitted size: 24400 tokens/);
  assert.match(summary, /Context freed: 24400 tokens/);
});

test("separates omitted size from context actually freed when omitted text remains resident", () => {
  const { store, request } = waitingFixture();
  const retainedSmallerPlan = {
    ...smallerPlan,
    score: { ...smallerPlan.score, tokensUsed: 21_000 },
  };
  const summary = waitingOmissionsBySize({
    request,
    currentSnapshot: store.snapshot(),
    originalPlan,
    requested,
    smallerPlan: retainedSmallerPlan,
  });
  assert.match(summary, /Estimated omitted size: 24400 tokens/);
  assert.match(summary, /Context freed: 8400 tokens/);
  assert.match(summary, /remained resident/);
});

test("does not call an unsuccessful smaller plan completed or combine revisions", () => {
  const { store, request } = waitingFixture();
  const waitingSmallerPlan = planUnattendedLoad(
    requested,
    { totalContext: 0, alreadyLoaded: [] },
    ["drop-a"],
  );
  assert.equal(
    waitingOmissionsBySize({
      request,
      currentSnapshot: store.snapshot(),
      originalPlan,
      requested,
      smallerPlan: waitingSmallerPlan,
    }),
    null,
  );
  assert.equal(
    waitingOmissionsBySize({
      request,
      currentSnapshot: store.snapshot(),
      originalPlan,
      requested: requested.map((item) =>
        item.id === "drop-a" ? { ...item, tokens: 11_999 } : item,
      ),
      smallerPlan,
    }),
    null,
  );
});

test("returns nothing when a later snapshot no longer has the request pending", () => {
  const { store, request } = waitingFixture();
  assert.equal(store.answer(request.id, "yes", "person").status, "answered");
  assert.equal(
    waitingOmissionsBySize({
      request,
      currentSnapshot: store.snapshot(),
      originalPlan,
      requested,
      smallerPlan,
    }),
    null,
  );
});
