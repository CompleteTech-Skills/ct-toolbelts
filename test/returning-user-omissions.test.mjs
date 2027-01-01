import assert from "node:assert/strict";
import test from "node:test";
import { planWaitingLoadRetry } from "../packages/core/src/waiting-load-retry.ts";
import { returningUserOmissionsSection } from "../packages/picker/src/returning-user-omissions.ts";
import { createWaitingRequests } from "../packages/core/src/waiting-requests.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const context = { totalContext: 100_000, alreadyLoaded: [] };
const belt = { id: "belt:daily", name: "Daily Belt", version: "1.2.3" };
const requested = [
  {
    id: "large",
    name: "Large <img src=x onerror=alert(1)>",
    kind: "tool",
    tokens: 29_480,
  },
  { id: "small", name: "Small", kind: "skill", tokens: 100 },
];

function makeQueue() {
  let id = 0;
  return createWaitingRequests({
    now: () => new Date("2026-12-30T10:00:00.000Z"),
    newId: () => `request-${++id}`,
  });
}

test("shows omissions after a smaller load and keeps its waiting request untouched", () => {
  const queue = makeQueue();
  const full = planWaitingLoadRetry({
    requested,
    context,
    belt,
    waitingRequests: queue,
  });
  assert.equal(full.plan.status, "waiting");
  assert.equal(full.plan.score.display, "75");
  const smaller = planWaitingLoadRetry({
    requested,
    context,
    belt,
    waitingRequests: queue,
    pendingRequestId: full.waitingRequest.id,
    chosenIds: ["small"],
  });
  assert.equal(smaller.plan.status, "go-ahead");

  const before = queue.snapshot();
  const section = returningUserOmissionsSection(
    smaller,
    full.waitingRequest,
    belt,
  );
  assert.ok(section);
  const html = renderNodes([section]);
  assert.match(html, /Smaller load went ahead with score 0\.8/);
  assert.match(
    html,
    /Large &lt;img src=x onerror=alert\(1\)&gt; \(29480 tokens\)/,
  );
  assert.match(html, /full load scored 75 \(limit 75\)/);
  assert.doesNotMatch(html, /<img/);
  assert.deepEqual(queue.snapshot(), before);
});

test("does not show omissions for a still-waiting retry", () => {
  const queue = makeQueue();
  const full = planWaitingLoadRetry({
    requested,
    context,
    belt,
    waitingRequests: queue,
  });
  const waiting = planWaitingLoadRetry({
    requested,
    context,
    belt,
    waitingRequests: queue,
    pendingRequestId: full.waitingRequest.id,
    chosenIds: ["large", "small"],
  });
  assert.equal(waiting.plan.status, "waiting");
  assert.equal(
    returningUserOmissionsSection(waiting, full.waitingRequest, belt),
    null,
  );
});

test("hides obsolete summaries for a changed version, different request, or resolved request", () => {
  const queue = makeQueue();
  const full = planWaitingLoadRetry({
    requested,
    context,
    belt,
    waitingRequests: queue,
  });
  const smaller = planWaitingLoadRetry({
    requested,
    context,
    belt,
    waitingRequests: queue,
    pendingRequestId: full.waitingRequest.id,
    chosenIds: ["small"],
  });
  assert.equal(
    returningUserOmissionsSection(smaller, full.waitingRequest, {
      ...belt,
      version: "1.2.4",
    }),
    null,
  );
  assert.equal(
    returningUserOmissionsSection(
      smaller,
      { ...full.waitingRequest, id: "other" },
      belt,
    ),
    null,
  );
  assert.equal(
    returningUserOmissionsSection(
      smaller,
      { ...full.waitingRequest, status: "approved" },
      belt,
    ),
    null,
  );
});
