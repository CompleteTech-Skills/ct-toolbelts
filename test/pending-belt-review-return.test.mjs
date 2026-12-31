import assert from "node:assert/strict";
import test from "node:test";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { createPendingBeltReviewReturn } from "../packages/picker/src/pending-belt-review-return.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const download = Object.freeze({
  id: "first",
  kind: "approval",
  itemId: "belt:notes",
  itemName: "Notes",
  operation: "download",
  reason: "Get the files",
  version: "1.0.0",
  askedAt: "2026-12-30T10:00:00.000Z",
  status: "waiting",
  answeredAt: null,
});
const load = Object.freeze({
  ...download,
  id: "second",
  operation: "load",
  reason: "Use the tools",
});

function details(request) {
  return {
    requestId: request.id,
    belt: request.itemName,
    items: [
      {
        id: request.operation + "-item",
        name: request.operation === "load" ? "Read notes" : "Fetch notes",
        kind: "skill",
        provider: "Notebook",
        version: "v2",
        trust: "Community",
        flags: [],
        decision: {
          outcome: "approval-required",
          reason: "First use",
          requiresHumanApproval: true,
        },
      },
    ],
  };
}

function fixture(read = details) {
  const state = {
    rows: Object.freeze([load, download]),
    reads: [],
    listReads: 0,
    offline: false,
  };
  state.controller = createPendingBeltReviewReturn(
    {
      async list() {
        state.listReads++;
        if (state.offline) throw new Error("private queue error");
        return state.rows;
      },
    },
    async (request) => {
      state.reads.push(request);
      return read(request);
    },
  );
  return state;
}

function* forms(nodes) {
  for (const node of nodes) {
    if (node.tag === "form") yield node;
    else if (node.children) yield* forms(node.children);
  }
}

// Submit the actual hidden fields, including the action and item versions.
function form(result, action, id) {
  for (const node of forms(result.view.body)) {
    const values = {};
    for (const child of node.children) {
      if (child.tag === "input" && child.attrs.type === "hidden")
        (values[child.attrs.name] ??= []).push(child.attrs.value);
    }
    if (
      values.action[0] === action &&
      (id === undefined || values.requestId?.[0] === id)
    )
      return values;
  }
  assert.fail(`Missing ${action} form for ${id ?? "review"}`);
}

const select = (request) => ({
  action: ["open-pending-request"],
  requestId: [request.id],
});
const back = { action: ["back-to-pending-requests"] };

function browsed(result) {
  assert.notEqual(result.status, "proposed");
  assert.equal("answers" in result, false);
  assert.deepEqual(accessibilityProblems(result.view), []);
  return renderNodes(result.view.body);
}

test("same belt and version reopen the exact operation and leave both requests unanswered", async () => {
  const { controller, rows, reads } = fixture();
  const before = structuredClone(rows);
  const list = await controller.open();
  assert.match(browsed(list), /Unanswered requests: 2/);
  assert.deepEqual(reads, []);

  const first = await controller.select(
    form(list, "open-pending-request", download.id),
  );
  assert.equal(first.status, "review");
  assert.deepEqual(first.request, download);
  assert.match(browsed(first), /Fetch notes/);
  assert.match(browsed(first), /only proposes/i);
  assert.doesNotMatch(browsed(first), /Read notes/);
  assert.deepEqual(form(first, "approve-belt").request, [download.id]);
  const returned = await controller.select(
    form(first, "back-to-pending-requests"),
  );
  assert.match(browsed(returned), /without answering/i);

  const second = await controller.select(
    form(returned, "open-pending-request", load.id),
  );
  assert.match(browsed(second), /Read notes/);
  assert.doesNotMatch(browsed(second), /Fetch notes/);
  const left = await controller.select(form(second, "refuse-belt"));
  assert.match(browsed(left), /Unanswered requests: 2/);
  const closed = await controller.select(form(left, "cancel-pending-requests"));
  assert.equal(closed.status, "cancelled");
  browsed(closed);
  assert.deepEqual(reads, [download, load]);
  assert.deepEqual(rows, before);
});

test("a failed detail read offers the same request again and keeps the other reachable", async () => {
  let failed = false;
  const { controller, rows } = fixture((request) => {
    if (!failed) {
      failed = true;
      throw new Error("private detail error");
    }
    return details(request);
  });
  const before = structuredClone(rows);
  const error = await controller.select(select(load));
  assert.equal(error.status, "details-unavailable");
  assert.match(browsed(error), /unavailable.*try again/i);
  assert.doesNotMatch(browsed(error), /private|approve-belt|refuse-belt/);
  assert.deepEqual(
    form(error, "open-pending-request", download.id),
    select(download),
  );
  const retry = await controller.select(
    form(error, "open-pending-request", load.id),
  );
  assert.match(browsed(retry), /Read notes/);
  assert.deepEqual(rows, before);
});

test("missing or mismatched details cannot open a different review", async () => {
  for (const wrong of [
    null,
    details(download),
    { ...details(load), items: [null] },
    { ...details(load), items: [] },
    { ...details(load), items: Array(2).fill(details(load).items[0]) },
    { ...details(load), belt: "Another belt" },
  ]) {
    const { controller } = fixture(() => wrong);
    const result = await controller.select(select(load));
    assert.equal(result.status, "details-unavailable");
    assert.doesNotMatch(
      browsed(result),
      /approve-belt|refuse-belt|Another belt|Fetch notes/,
    );
    assert.deepEqual(
      form(result, "open-pending-request", download.id),
      select(download),
    );
  }
});

test("Back refreshes the queue when the other request disappears and a new one arrives", async () => {
  const state = fixture();
  const review = await state.controller.select(select(load));
  const arrival = Object.freeze({ ...download, id: "replacement" });
  state.rows = Object.freeze([load, arrival]);
  const before = state.listReads;
  const list = await state.controller.select(
    form(review, "back-to-pending-requests"),
  );
  assert.equal(state.listReads, before + 1);
  assert.doesNotMatch(browsed(list), /value="first"/);
  assert.deepEqual(
    form(list, "open-pending-request", arrival.id),
    select(arrival),
  );
  assert.deepEqual(form(list, "open-pending-request", load.id), select(load));
  const stale = await state.controller.select(select(download));
  assert.match(browsed(stale), /no longer waiting/i);
  assert.deepEqual(state.reads, [load]);
  assert.deepEqual(state.rows, [load, arrival]);
});

test("an external answer during the detail read takes precedence over the returned details", async () => {
  const pending = Promise.withResolvers();
  const started = Promise.withResolvers();
  const state = fixture((request) => {
    if (request.id !== load.id) return details(request);
    started.resolve();
    return pending.promise;
  });
  const opening = state.controller.select(select(load));
  await started.promise;
  state.rows = Object.freeze([
    { ...load, status: "refused", answeredAt: "2026-12-30T11:00:00.000Z" },
    download,
  ]);
  pending.resolve(details(load));
  const result = await opening;
  assert.match(browsed(result), /no longer waiting/i);
  assert.doesNotMatch(browsed(result), /Read notes|approve-belt/);
  const other = await state.controller.select(
    form(result, "open-pending-request", download.id),
  );
  assert.match(browsed(other), /Fetch notes/);
});

test("return read failure is retryable and never reports an empty queue", async () => {
  const state = fixture();
  await state.controller.select(select(download));
  state.offline = true;
  const error = await state.controller.select(back);
  assert.equal(error.status, "unavailable");
  assert.doesNotMatch(browsed(error), /private|There are no unanswered/);
  state.offline = false;
  const list = await state.controller.select(
    form(error, "retry-pending-requests"),
  );
  assert.match(browsed(list), /Unanswered requests: 2/);
  assert.deepEqual(state.reads, [download]);
});

test("only the explicit current review form can produce a proposal and it never writes", async () => {
  const { controller, rows } = fixture();
  const before = structuredClone(rows);
  const review = await controller.select(select(load));
  const post = form(review, "approve-belt");
  const proposal = await controller.select(post);
  assert.equal(proposal.status, "proposed");
  assert.equal(proposal.requestId, load.id);
  assert.deepEqual(proposal.answers, [{ id: "load-item", version: "v2" }]);
  const list = await controller.select(back);
  assert.match(browsed(list), /Unanswered requests: 2/);
  browsed(await controller.select(post));
  assert.deepEqual(rows, before);
});

test("stale, ambiguous and cross-request submissions never propose an answer", async () => {
  const state = fixture();
  const { controller } = state;
  const post = form(await controller.select(select(load)), "approve-belt");
  for (const invalid of [
    {
      ...post,
      request: [download.id],
      item: [JSON.stringify(["download-item", "v2"])],
    },
    { ...post, action: ["approve-belt", "refuse-belt"] },
    { ...post, item: [] },
    { ...post, item: [JSON.stringify(["load-item", "old"])] },
  ]) {
    await controller.select(select(load));
    browsed(await controller.select(invalid));
  }
  await controller.select(select(load));
  state.rows = [download];
  const missing = await controller.select(post);
  assert.match(browsed(missing), /no longer waiting/i);
  assert.deepEqual(
    form(missing, "open-pending-request", download.id),
    select(download),
  );
});

test("changed or unreadable details at submission require another review", async () => {
  let current = details(load);
  const state = fixture(() => current);
  const { controller } = state;
  const post = form(await controller.select(select(load)), "approve-belt");
  current.items[0].version = "v3";
  const updated = await controller.select(post);
  assert.match(browsed(updated), /v3/);
  const retry = form(updated, "approve-belt");
  current = null;
  const unavailable = await controller.select(retry);
  assert.equal(unavailable.status, "details-unavailable");
  assert.match(browsed(unavailable), /Unanswered requests: 2/);
});

test("leaving during a delayed submission prevents a late proposal", async () => {
  const pending = Promise.withResolvers();
  const started = Promise.withResolvers();
  const state = fixture((request) => {
    if (state.reads.length === 1) return details(request);
    started.resolve();
    return pending.promise;
  });
  const review = await state.controller.select(select(load));
  const submitting = state.controller.select(form(review, "approve-belt"));
  await started.promise;
  const list = await state.controller.returnToList();
  assert.match(browsed(list), /without answering/i);
  pending.resolve(details(load));
  browsed(await submitting);
  assert.deepEqual(state.rows, [load, download]);
});

test("an ambiguous request ID or a different question cannot supply an approval review", async () => {
  const state = fixture();
  state.rows = [download, { ...load, id: download.id }];
  const ambiguous = await state.controller.select(select(download));
  assert.equal(ambiguous.status, "unavailable");
  browsed(ambiguous);
  state.rows = [download, { ...load, kind: "score" }];
  const score = await state.controller.select(select(load));
  assert.doesNotMatch(browsed(score), /approve-belt/);
  assert.deepEqual(
    form(score, "open-pending-request", download.id),
    select(download),
  );
  assert.deepEqual(state.reads, []);
});

test("a changed operation under the same ID invalidates the displayed review", async () => {
  const state = fixture();
  const review = await state.controller.select(select(load));
  state.rows = [{ ...load, operation: "download" }];
  const changed = await state.controller.select(form(review, "approve-belt"));
  assert.match(browsed(changed), /request changed/i);
  assert.deepEqual(state.reads, [load]);
});
