import assert from "node:assert/strict";
import test from "node:test";
import { createWaitingRequests } from "../packages/core/src/waiting-requests.ts";
import { createPendingRequestsKeyboard } from "../packages/adapters/pi/src/pending-requests-keyboard.ts";

function makeRequest(id, overrides = {}) {
  return {
    id,
    kind: "approval",
    itemId: `skill:${id}`,
    itemName: "Report Helper",
    version: "1.0.0",
    operation: "load",
    reason: "Waiting for a person to approve this item.",
    askedAt: "2026-12-30T10:00:00.000Z",
    status: "waiting",
    answeredAt: null,
    ...overrides,
  };
}

function makeReader(initialRequests) {
  let items = initialRequests.map((entry) => ({ ...entry }));
  const calls = [];
  const reader = {
    list() {
      calls.push("list");
      return items.map((entry) => ({ ...entry }));
    },
    answer() {
      calls.push("answer");
      throw new Error("answer must never be called");
    },
    take() {
      calls.push("take");
      throw new Error("take must never be called");
    },
  };
  return {
    reader,
    calls,
    set(next) {
      items = next.map((entry) => ({ ...entry }));
    },
    raw() {
      return items.map((entry) => ({ ...entry }));
    },
  };
}

function createHarness(initialRequests) {
  const store = makeReader(initialRequests);
  const events = [];
  const screen = createPendingRequestsKeyboard(store.reader, (event) => {
    events.push(event);
  });
  return { store, events, screen };
}

function focusActionsAndRun(screen) {
  screen.handleInput("\t"); // actions
  screen.handleInput("\r"); // open
}

test("empty queue is explicit, disables opening, and closes distinctly from declining", () => {
  const { store, events, screen } = createHarness([]);
  const rendered = screen.render(120).join("\n");
  assert.match(rendered, /Unanswered requests: 0/);
  assert.match(rendered, /no unanswered requests waiting/i);
  assert.match(rendered, /Open request \(not available\)/);

  // Attempting to run the disabled open action emits nothing.
  screen.handleInput("\t"); // rows
  screen.handleInput("\t"); // actions
  screen.handleInput("\r"); // Open request (disabled)
  assert.deepEqual(events, []);

  // Selecting Close without answering emits a closed event.
  screen.handleInput("\x1b[B"); // Close without answering
  screen.handleInput("\r");
  assert.equal(events.length, 1);
  assert.equal(events[0].type, "closed");
  assert.match(events[0].message, /without answering/i);
  assert.equal(store.calls.length, 2); // initial view and close
  assert.ok(store.calls.every((name) => name === "list"));
});

test("two outstanding versions with similar names display operation, item identity, version, and reason", () => {
  const v1 = makeRequest("req-v1", {
    itemId: "skill:report-helper",
    itemName: "Report Helper",
    version: "1.0.0",
    operation: "download",
    reason: "First download needs approval.",
    askedAt: "2026-12-30T10:01:00.000Z",
  });
  const v2 = makeRequest("req-v2", {
    itemId: "skill:report-helper-v2",
    itemName: "Report Helper",
    version: "1.0.1",
    operation: "load",
    reason: "Load limit exceeded for this version.",
    askedAt: "2026-12-30T10:02:00.000Z",
  });
  const { store, events, screen } = createHarness([v1, v2]);
  const before = store.raw();

  const rendered = screen.render(160).join("\n");
  assert.match(
    rendered,
    /Download: Report Helper \(skill:report-helper\) 1\.0\.0 - Reason: First download needs approval\. \| req-v1/,
  );
  assert.match(
    rendered,
    /Load: Report Helper \(skill:report-helper-v2\) 1\.0\.1 - Reason: Load limit exceeded for this version\. \| req-v2/,
  );

  // Move to the second version and open it.
  screen.handleInput("\t"); // rows
  screen.handleInput("\x1b[B"); // req-v2
  focusActionsAndRun(screen);

  assert.equal(events.length, 1);
  assert.equal(events[0].type, "open");
  assert.equal(events[0].request.id, "req-v2");
  assert.equal(events[0].request.operation, "load");
  assert.equal(events[0].request.itemId, "skill:report-helper-v2");
  assert.equal(events[0].request.version, "1.0.1");
  assert.equal(
    events[0].request.reason,
    "Load limit exceeded for this version.",
  );

  // Reader remained unchanged and read-only.
  assert.deepEqual(store.raw(), before);
  assert.ok(store.calls.every((name) => name === "list"));
  assert.ok(screen.requests().every((entry) => entry.status === "waiting"));
});

test("preserves focus by request identity when a new request arrives and reorders the list", () => {
  const first = makeRequest("req-b", {
    itemId: "skill:beta",
    itemName: "Beta",
    version: "1.0.0",
    askedAt: "2026-12-30T10:02:00.000Z",
  });
  const second = makeRequest("req-c", {
    itemId: "skill:gamma",
    itemName: "Gamma",
    version: "2.0.0",
    askedAt: "2026-12-30T10:03:00.000Z",
  });
  const { store, events, screen } = createHarness([first, second]);

  // Highlight req-c.
  screen.handleInput("\t"); // rows
  screen.handleInput("\x1b[B"); // req-c
  assert.match(screen.render(160).join("\n"), /> \[ \] Load: Gamma.*req-c/);

  // A new request arrives with an earlier timestamp so it sorts first.
  const earlier = makeRequest("req-a", {
    itemId: "skill:alpha",
    itemName: "Alpha",
    version: "0.9.0",
    askedAt: "2026-12-30T10:00:00.000Z",
  });
  store.set([second, earlier, first]);
  screen.refresh();

  const after = screen.render(160).join("\n");
  assert.match(after, /> \[ \] Load: Gamma.*req-c/);
  assert.doesNotMatch(after, /> \[ \] Load: Alpha.*req-a/);

  // Opening opens the preserved request identity, not the new arrival.
  focusActionsAndRun(screen);
  assert.equal(events.length, 1);
  assert.equal(events[0].type, "open");
  assert.equal(events[0].request.id, "req-c");
  assert.equal(store.raw().length, 3);
  assert.ok(store.calls.every((name) => name === "list"));
});

test("refreshes the list without opening when the highlighted request disappears before open", () => {
  const first = makeRequest("req-1", {
    itemName: "First Item",
    askedAt: "2026-12-30T10:01:00.000Z",
  });
  const second = makeRequest("req-2", {
    itemName: "Second Item",
    askedAt: "2026-12-30T10:02:00.000Z",
  });
  const { store, events, screen } = createHarness([first, second]);

  screen.handleInput("\t"); // rows
  screen.handleInput("\x1b[B"); // highlight req-2

  // Request disappears between highlight and open (without calling refresh first).
  store.set([first]);
  focusActionsAndRun(screen);

  assert.equal(events.length, 1);
  assert.equal(events[0].type, "refreshed");
  assert.equal(events[0].reason, "stale-or-missing");
  assert.match(events[0].message, /no longer waiting/i);

  const rendered = screen.render(160).join("\n");
  assert.match(rendered, /no longer waiting/i);
  assert.match(rendered, /First Item/);
  assert.doesNotMatch(rendered, /Second Item/);
  assert.ok(store.calls.every((name) => name === "list"));
});

test("closing with Escape leaves requests waiting and works with createWaitingRequests", () => {
  let idCounter = 0;
  const queue = createWaitingRequests({
    now: () => new Date("2026-12-30T10:00:00.000Z"),
    newId: () => `wait-${++idCounter}`,
  });
  queue.add({
    kind: "flagged",
    itemId: "tool:scanner",
    itemName: "Scanner Tool",
    version: "3.1.0",
    operation: "download",
    reason: "Flagged for manual review.",
  });

  const before = queue.snapshot();
  const events = [];
  const screen = createPendingRequestsKeyboard(queue, (event) => {
    events.push(event);
  });

  screen.handleInput("\x1b");
  assert.equal(events.length, 1);
  assert.equal(events[0].type, "closed");
  assert.match(events[0].message, /still waiting/i);

  assert.deepEqual(queue.snapshot(), before);
  assert.equal(queue.list()[0].status, "waiting");
  assert.equal(queue.list()[0].answeredAt, null);
});

test("refreshes with invalid-selection when open is pressed after the focused row vanishes on refresh", () => {
  const only = makeRequest("req-only");
  const { store, events, screen } = createHarness([only]);

  screen.handleInput("\t"); // rows
  store.set([makeRequest("req-new", { askedAt: "2026-12-30T10:05:00.000Z" })]);
  screen.refresh();

  // The previously focused row is gone so no row is focused.
  focusActionsAndRun(screen);
  assert.equal(events.length, 1);
  assert.equal(events[0].type, "refreshed");
  assert.equal(events[0].reason, "invalid-selection");
  assert.match(events[0].message, /Choose one unanswered request/i);
  assert.equal(store.calls.length, 3); // initial view, refresh and invalid selection
  assert.ok(store.calls.every((name) => name === "list"));
});

for (const [field, value] of Object.entries({
  kind: "flagged",
  itemId: "skill:other",
  version: "2.0.0",
  operation: "download",
})) {
  for (const refreshFirst of [false, true]) {
    test(`a reused ID with a new ${field} cannot inherit focus or open ${refreshFirst ? "after refresh" : "before refresh"}`, () => {
      const original = makeRequest("r1");
      const replacement = { ...original, [field]: value };
      const { store, events, screen } = createHarness([original]);
      screen.handleInput("\t");
      store.set([replacement]);

      if (refreshFirst) {
        screen.refresh();
        assert.doesNotMatch(screen.render(160).join("\n"), /> \[ \]/);
      }
      focusActionsAndRun(screen);
      assert.equal(events.length, 1);
      assert.equal(events[0].type, "refreshed");
      assert.equal(
        events[0].reason,
        refreshFirst ? "invalid-selection" : "stale-or-missing",
      );
      assert.deepEqual(screen.requests(), [replacement]);
      assert.doesNotMatch(screen.render(160).join("\n"), /> \[ \]/);

      // Only an explicit selection may open the replacement.
      screen.handleInput("\x1b[Z"); // back to rows
      screen.handleInput("\x1b[B");
      focusActionsAndRun(screen);
      assert.deepEqual(events[1], { type: "open", request: replacement });
    });
  }
}

test("Open and the screen share one fresh queue read even when the next read refuses the request", () => {
  const original = makeRequest("r1");
  const waiting = { ...original, reason: "Updated reason" };
  const refused = {
    ...waiting,
    status: "refused",
    answeredAt: "2026-12-30T10:01:00.000Z",
  };
  let reads = 0;
  const reader = {
    list() {
      reads++;
      if (reads === 1) return [original];
      return reads === 2 ? [waiting] : [refused];
    },
  };
  const events = [];
  const screen = createPendingRequestsKeyboard(reader, (event) => {
    events.push(event);
    if (event.type === "open") {
      assert.deepEqual(screen.requests(), [event.request]);
      assert.match(screen.render(160).join("\n"), /Updated reason/);
    }
  });

  screen.handleInput("\t");
  focusActionsAndRun(screen);
  assert.deepEqual(events, [{ type: "open", request: waiting }]);
  assert.equal(reads, 2);

  screen.handleInput("\r");
  assert.equal(events[1].type, "refreshed");
  assert.equal(events[1].reason, "stale-or-missing");
  assert.deepEqual(screen.requests(), []);
  assert.match(screen.render(160).join("\n"), /Open request \(not available\)/);
  assert.equal(reads, 3);
});
